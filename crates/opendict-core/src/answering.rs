//! Answering Lookups and suggestions from a set of Dictionaries.

use std::sync::Arc;

use crate::format::{DictionaryReader, Location, RawRecord};
use crate::index::{Start, StoredIndex, index_key};
use crate::lemma;
use crate::library::DictionaryInfo;
use crate::markup::{Piece, pieces};
use crate::merge::{Filed, merge};
use crate::near::near;
use crate::pattern::Pattern;
use crate::scan::Stamp;
use crate::signature::Sieve;

/// The longest `@@@LINK=` chain the Library follows before giving up.
const MAX_REDIRECTS: usize = 8;

/// What the Dictionaries say about one Headword.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Answers {
    /// One Entry per Dictionary that has the Headword, in the order they answer.
    pub entries: Vec<Entry>,
    /// The Dictionaries that could not be read. They keep nothing from the others.
    pub failures: Vec<AnswerFailure>,
}

/// What one Dictionary says about one Headword.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub dictionary_id: String,
    pub dictionary_title: String,
    /// The Entry's content: untrusted HTML that must be rendered in isolation.
    pub html: String,
}

/// Why a Dictionary did not answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnswerFailure {
    pub dictionary_id: String,
    pub dictionary_title: String,
    pub reason: String,
}

impl Entry {
    /// The first audio the Entry offers: the target of its first `sound://` link, as a
    /// path inside the Dictionary written the way the Entry writes it (`uk/apple.mp3`).
    pub fn sound(&self) -> Option<String> {
        const SCHEME: &str = "sound://";
        pieces(&self.html).find_map(|piece| {
            let (Piece::Open(tag) | Piece::Alone(tag)) = piece else {
                return None;
            };
            let href = tag.attribute("href")?;
            let (scheme, path) = href.trim().split_at_checked(SCHEME.len())?;
            (scheme.eq_ignore_ascii_case(SCHEME) && !path.is_empty()).then(|| path.to_owned())
        })
    }
}

/// What the headword column offers for what the reader typed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestions {
    /// Headwords in index order: the matches first, then the headwords that follow them.
    /// Before them all stands the query's own spelling, if it is filed, since the index does
    /// not tell it from others such as "March" and "march"; then the base form.
    pub items: Vec<Suggestion>,
    /// The query was an inflected form of a headword.
    pub lemma: Option<Lemma>,
    /// Nothing matched exactly or by prefix; the items are close spellings.
    pub near: bool,
    /// Nothing matched; the items are the headwords after where the query would stand.
    pub miss: bool,
    /// The query was empty; the items are the headword index from its start.
    pub browse: bool,
}

/// One headword in the headword column.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestion {
    pub headword: String,
    /// How many enabled Dictionaries file this headword.
    pub count: usize,
}

impl From<Filed<'_>> for Suggestion {
    fn from(filed: Filed<'_>) -> Suggestion {
        Suggestion {
            headword: filed.headword.to_owned(),
            count: filed.count,
        }
    }
}

/// An inflected form and the headword of its base form.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lemma {
    pub from: String,
    pub to: String,
}

/// A Dictionary in the Library, open.
pub(crate) struct Dictionary {
    pub info: DictionaryInfo,
    pub reader: Arc<dyn DictionaryReader>,
    pub stamp: Stamp,
    /// Present when `info.index` is ready. A Dictionary answers once it is.
    pub index: Option<StoredIndex>,
}

impl Dictionary {
    /// The Entry for exactly `headword`: its records there, several kept together,
    /// redirects followed.
    pub fn entry(&self, headword: &str) -> Result<Option<Entry>, AnswerFailure> {
        let Some(index) = &self.index else {
            return Ok(None);
        };
        let texts = self
            .texts(index, headword)
            .map_err(|reason| AnswerFailure {
                dictionary_id: self.info.id.clone(),
                dictionary_title: self.info.title.clone(),
                reason,
            })?;
        Ok((!texts.is_empty()).then(|| Entry {
            dictionary_id: self.info.id.clone(),
            dictionary_title: self.info.title.clone(),
            html: texts.join("\n"),
        }))
    }

    /// The records filed under `headword`, each redirect followed to the first record of
    /// its target.
    fn texts(&self, index: &StoredIndex, headword: &str) -> Result<Vec<String>, String> {
        let locations = |headword: &str| index.locations(headword).map_err(|e| e.to_string());
        let read = |at: Location| self.reader.record(at).map_err(|e| e.to_string());
        // One headword's records usually share a block of the file, which the reader
        // keeps: all of them are read before any redirect leads elsewhere.
        let records: Vec<RawRecord> = locations(headword)?
            .into_iter()
            .map(read)
            .collect::<Result<_, _>>()?;
        let mut texts = Vec::new();
        for mut record in records {
            let mut visited = vec![headword.to_owned()];
            loop {
                let target = match record {
                    RawRecord::Text(text) => {
                        texts.push(text);
                        break;
                    }
                    RawRecord::Link(target) => target,
                };
                if visited.contains(&target) || visited.len() > MAX_REDIRECTS {
                    break;
                }
                let Some(&next) = locations(&target)?.first() else {
                    break;
                };
                visited.push(target);
                record = read(next)?;
            }
        }
        Ok(texts)
    }
}

/// The Dictionaries a Lookup runs against: the enabled Dictionaries of one Group in that
/// Group's order, or of the whole Library in Library order.
///
/// An index found damaged while it is read stops contributing where the damage starts;
/// [`Answering::look_up`] says so, and the next scan rebuilds it.
pub(crate) struct Answering<'a> {
    pub dictionaries: Vec<&'a Dictionary>,
}

impl<'a> Answering<'a> {
    pub fn look_up(&self, headword: &str) -> Answers {
        let mut answers = Answers::default();
        for dictionary in &self.dictionaries {
            match dictionary.entry(headword) {
                Ok(entry) => answers.entries.extend(entry),
                Err(failure) => answers.failures.push(failure),
            }
        }
        answers
    }

    /// The headword these Dictionaries offer first for the query `typed`, whose key is
    /// `key`, as the column would: the query itself when it is a headword, else its base
    /// form, else the first headword starting with it. Close spellings are not looked for.
    pub fn offer(&self, typed: &str, key: &str) -> Option<&'a str> {
        let first = self.from(Start::AtKey(key), 1).into_iter().next();
        let exact = first.filter(|filed| filed.key == key);
        self.as_typed(typed, key)
            .or(exact)
            .or_else(|| self.base_headword(key, false))
            .or_else(|| first.filter(|filed| filed.key.starts_with(key)))
            .map(|filed| filed.headword)
    }

    /// Up to `limit` suggestions for `query`: see [`crate::Library::suggest`].
    pub fn suggest(&self, query: &str, limit: usize) -> Suggestions {
        let typed = query.trim();
        let key = index_key(typed);
        // A pattern offers only its matches; Lemmatization does not apply to it.
        if let Some(pattern) = Pattern::parse(&key) {
            return self.suggest_pattern(&pattern, limit);
        }
        let mut items = self.from(Start::AtKey(&key), limit);
        let browse = key.is_empty();
        let first = items.first().copied();
        let matched = first.is_some_and(|first| first.key.starts_with(&key));
        let mut base = None;
        if !browse && limit > 0 {
            // A query that is itself a headword stays first; its base form follows it.
            let is_headword = first.is_some_and(|first| first.key == key);
            base = self.base_headword(&key, is_headword);
            if let Some(base) = base {
                if matched {
                    put(&mut items, base, usize::from(is_headword), limit);
                } else {
                    // Nothing starts with the query: the column reads on from the base form.
                    let after = Start::After(base.key, base.headword);
                    items = std::iter::once(base)
                        .chain(self.from(after, limit - 1))
                        .collect();
                }
            }
            if is_headword && let Some(same) = self.as_typed(typed, &key) {
                put(&mut items, same, 0, limit);
            }
        }
        // No headword starts with the query and it has no base form filed: offer close
        // spellings, and failing those, the index from where the query would stand.
        let unanswered = !browse && !matched && base.is_none();
        let mut is_near = false;
        if unanswered {
            let close = near(self.indexes(), &key, limit);
            if !close.is_empty() {
                items = close;
                is_near = true;
            }
        }
        Suggestions {
            items: items.into_iter().map(Suggestion::from).collect(),
            lemma: base.map(|base| Lemma {
                from: typed.to_owned(),
                to: base.headword.to_owned(),
            }),
            near: is_near,
            miss: unanswered && !is_near,
            browse,
        }
    }

    fn suggest_pattern(&self, pattern: &Pattern<'_>, limit: usize) -> Suggestions {
        let start = Start::AtKey(pattern.prefix());
        let mut items = self.matching(pattern, start, limit);
        let miss = items.is_empty();
        if miss {
            // The index from where the pattern's letters would stand.
            items = self.from(start, limit);
        }
        Suggestions {
            items: items.into_iter().map(Suggestion::from).collect(),
            lemma: None,
            near: false,
            miss,
            browse: false,
        }
    }

    /// Up to `limit` more suggestions for `query`, after `headword`: see
    /// [`crate::Library::suggest_after`].
    pub fn suggest_after(&self, query: &str, headword: &str, limit: usize) -> Vec<Suggestion> {
        let (query, key) = (index_key(query.trim()), index_key(headword));
        let after = Start::After(&key, headword);
        let items = match Pattern::parse(&query) {
            Some(pattern) if pattern.matches(&key) => self.matching(&pattern, after, limit),
            _ => self.from(after, limit),
        };
        items.into_iter().map(Suggestion::from).collect()
    }

    /// The headword of the most likely base form of the query `key` that a Dictionary
    /// files: Lemmatization.
    fn base_headword(&self, key: &str, query_is_headword: bool) -> Option<Filed<'a>> {
        lemma::base_forms(key)
            .into_iter()
            .filter(|base| !(base.doubtful && query_is_headword))
            .map(|base| (index_key(&base.form), base.form))
            .filter(|(base, _)| !base.is_empty() && base != key)
            .find_map(|(base, form)| {
                let first = self.from(Start::AtKey(&base), 1).into_iter().next();
                let filed = first.filter(|filed| filed.key == base)?;
                Some(self.as_typed(&form, &base).unwrap_or(filed))
            })
    }

    /// The headword spelled exactly `typed`, whose key is `key`, if a Dictionary files it.
    fn as_typed(&self, typed: &str, key: &str) -> Option<Filed<'a>> {
        let mut filed = self.indexes().filter_map(|index| {
            index
                .rows(Start::AtKey(key), Sieve::OPEN)
                .take_while(|row| row.key == key)
                .find(|row| row.headword == typed)
        });
        let first = filed.next()?;
        Some(Filed {
            key: first.key,
            headword: first.headword,
            count: 1 + filed.count(),
        })
    }

    fn indexes(&self) -> impl Iterator<Item = &'a StoredIndex> {
        self.dictionaries.iter().filter_map(|d| d.index.as_ref())
    }

    /// The first `limit` headwords from `start` on.
    fn from(&self, start: Start<'_>, limit: usize) -> Vec<Filed<'a>> {
        merge(
            self.indexes().map(|index| index.rows(start, Sieve::OPEN)),
            limit,
        )
    }

    /// The first `limit` headwords from `start` on that match `pattern`.
    fn matching(&self, pattern: &Pattern<'_>, start: Start<'_>, limit: usize) -> Vec<Filed<'a>> {
        let rows = |index: &'a StoredIndex| {
            index
                .rows(start, pattern.sieve())
                .under(pattern.prefix())
                .filter(|row| pattern.matches(row.key))
        };
        merge(self.indexes().map(rows), limit)
    }
}

/// Moves `filed` to row `at` of `items`, which keep to `limit`.
fn put<'a>(items: &mut Vec<Filed<'a>>, filed: Filed<'a>, at: usize, limit: usize) {
    items.retain(|other| (other.key, other.headword) != (filed.key, filed.headword));
    items.insert(at, filed);
    items.truncate(limit);
}
