//! Word Books: named lists of the Headwords a reader saved, each with the Dictionary it came
//! from, when it was saved and an optional note. All of them are kept in one JSON file.

use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::json_file::JsonFile;

/// Stays the same for as long as the Word Book exists, whatever it is renamed to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct WordBookId(pub u64);

/// The kinds of file a Word Book can be exported to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    /// Fields separated by commas.
    Csv,
    /// Fields separated by tabs.
    Tsv,
}

/// One named Word Book. Its words are newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordBook {
    pub id: WordBookId,
    pub name: String,
    pub words: Vec<SavedWord>,
}

/// A Headword in a Word Book.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWord {
    pub headword: String,
    /// The Dictionary the reader was reading when they saved it.
    pub saved_from: SavedFrom,
    /// A note or example sentence; `None` when there is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(with = "unix_millis")]
    pub added: SystemTime,
}

/// The Dictionary a word was saved from. The title is kept too, so the word still says
/// where it came from after that Dictionary leaves the Library.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedFrom {
    pub dictionary_id: String,
    pub dictionary_title: String,
}

/// Every Word Book, and which one Ctrl/⌘ + D adds to.
#[derive(Debug, Clone)]
pub struct WordBooks {
    kept: JsonFile<Kept>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    /// In the order they were made.
    #[serde(default)]
    books: Vec<WordBook>,
    /// The Word Book new words go into.
    #[serde(default)]
    current: Option<WordBookId>,
    /// The id the next Word Book gets; ids are never reused.
    #[serde(default)]
    next_id: u64,
}

impl WordBooks {
    /// The Word Books kept in `file`: none when there is no such file yet, or when it was
    /// damaged and had to be [set aside](JsonFile::load).
    pub fn load(file: &Path) -> Result<WordBooks> {
        let kept = JsonFile::load(file)?;
        Ok(WordBooks { kept })
    }

    /// Where the Word Books file went when it was found damaged.
    pub fn set_aside(&self) -> Option<&Path> {
        self.kept.set_aside()
    }

    /// Takes the last change back: a word removed, a Word Book deleted.
    pub fn undo(&mut self) -> Result<()> {
        self.kept.undo()
    }

    /// Every Word Book, in the order they were made.
    pub fn books(&self) -> &[WordBook] {
        &self.kept.books
    }

    pub fn book(&self, id: WordBookId) -> Option<&WordBook> {
        self.kept.books.iter().find(|book| book.id == id)
    }

    /// The Word Book new words go into: the one the reader chose last, or `None` while
    /// there are no Word Books.
    pub fn current(&self) -> Option<&WordBook> {
        self.kept.current.and_then(|id| self.book(id))
    }

    /// Makes a new, empty Word Book called `name` and chooses it. Returns its id.
    pub fn create(&mut self, name: &str) -> Result<WordBookId> {
        let name = valid_name(name)?;
        self.kept.change(|kept| Ok(kept.create(name)))
    }

    /// Gives the Word Book a new name.
    pub fn rename(&mut self, id: WordBookId, name: &str) -> Result<()> {
        let name = valid_name(name)?;
        self.kept.change(|kept| {
            kept.book_mut(id)?.name = name;
            Ok(())
        })
    }

    /// Deletes the Word Book and every word in it. If it was the chosen one, the first
    /// Word Book left is chosen instead.
    pub fn delete(&mut self, id: WordBookId) -> Result<()> {
        self.kept.change(|kept| {
            kept.book_mut(id)?;
            kept.books.retain(|book| book.id != id);
            if kept.current == Some(id) {
                kept.current = kept.books.first().map(|book| book.id);
            }
            Ok(())
        })
    }

    /// Makes `id` the Word Book new words go into.
    pub fn choose(&mut self, id: WordBookId) -> Result<()> {
        self.kept.change(|kept| {
            kept.book_mut(id)?;
            kept.current = Some(id);
            Ok(())
        })
    }

    /// Saves `headword` to the chosen Word Book. One that is there already stays as it is,
    /// note and all. With no Word Book yet, one called `new_book` is made for it.
    pub fn save(
        &mut self,
        headword: &str,
        saved_from: SavedFrom,
        new_book: &str,
        at: SystemTime,
    ) -> Result<()> {
        let name = valid_name(new_book)?;
        // Not the id in the file: edited by hand, it may name a Word Book that is not there.
        let current = self.current().map(|book| book.id);
        self.kept.change(|kept| {
            let book = current.unwrap_or_else(|| kept.create(name));
            let words = &mut kept.book_mut(book)?.words;
            if !words.iter().any(|word| word.headword == headword) {
                let word = SavedWord {
                    headword: headword.to_owned(),
                    saved_from,
                    note: None,
                    added: at,
                };
                words.insert(0, word);
            }
            Ok(())
        })
    }

    /// Takes `headword` out of the Word Book. A word that is not there is left alone.
    pub fn remove(&mut self, book: WordBookId, headword: &str) -> Result<()> {
        self.kept.change(|kept| {
            let words = &mut kept.book_mut(book)?.words;
            words.retain(|word| word.headword != headword);
            Ok(())
        })
    }

    /// Sets the note on a saved word, as it was typed; a blank one removes it.
    pub fn set_note(&mut self, book: WordBookId, headword: &str, note: &str) -> Result<()> {
        self.kept.change(|kept| {
            let words = &mut kept.book_mut(book)?.words;
            let word = words
                .iter_mut()
                .find(|word| word.headword == headword)
                .ok_or_else(|| Error::NotInWordBook(headword.to_owned()))?;
            word.note = (!note.trim().is_empty()).then(|| note.to_owned());
            Ok(())
        })
    }

    /// Writes the Word Book to `file` for Anki or a spreadsheet: a header row (Headword,
    /// Note, Dictionary, Added), then one row per word in the Word Book's order. Times are
    /// UTC in ISO 8601. A field that holds the separator, a quote or a line break is
    /// quoted. The text is UTF-8 and says so (a byte order mark): without it Excel reads
    /// Chinese and Japanese as gibberish.
    pub fn export(&self, book: WordBookId, file: &Path, format: ExportFormat) -> Result<()> {
        let book = self.book(book).ok_or(Error::UnknownWordBook(book.0))?;
        let separator = match format {
            ExportFormat::Csv => ',',
            ExportFormat::Tsv => '\t',
        };
        let mut text = String::from('\u{feff}');
        let mut row = |fields: [&str; 4]| {
            for (at, field) in fields.into_iter().enumerate() {
                if at > 0 {
                    text.push(separator);
                }
                if field.contains([separator, '"', '\n', '\r']) {
                    text.push('"');
                    text.push_str(&field.replace('"', "\"\""));
                    text.push('"');
                } else {
                    text.push_str(field);
                }
            }
            text.push('\n');
        };
        row(["Headword", "Note", "Dictionary", "Added"]);
        for word in &book.words {
            row([
                &word.headword,
                word.note.as_deref().unwrap_or(""),
                &word.saved_from.dictionary_title,
                &iso_8601(word.added),
            ]);
        }
        // The reader's own file in the reader's own folder: written the way any program
        // writes one, whatever it is a link to and whoever may read it.
        std::fs::write(file, text).map_err(|error| Error::File {
            file: file.to_owned(),
            reason: error.to_string(),
        })
    }
}

impl Kept {
    fn create(&mut self, name: String) -> WordBookId {
        let id = WordBookId(self.next_id);
        self.next_id += 1;
        self.books.push(WordBook {
            id,
            name,
            words: Vec::new(),
        });
        self.current = Some(id);
        id
    }

    fn book_mut(&mut self, id: WordBookId) -> Result<&mut WordBook> {
        self.books
            .iter_mut()
            .find(|book| book.id == id)
            .ok_or(Error::UnknownWordBook(id.0))
    }
}

/// `time` in UTC to the second, as `2026-11-17T09:30:00Z`.
fn iso_8601(time: SystemTime) -> String {
    let seconds = time
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    // Days to a civil date (Howard Hinnant's algorithm), for days since 1970-01-01.
    let z = days + 719_468;
    let era = z / 146_097;
    let day_of_era = z % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        of_day / 3600,
        of_day % 3600 / 60,
        of_day % 60
    )
}

fn valid_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::BlankWordBookName);
    }
    Ok(name.to_owned())
}

/// Times are kept as milliseconds since the Unix epoch.
mod unix_millis {
    use super::{Duration, SystemTime};
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    pub fn serialize<S: Serializer>(time: &SystemTime, serializer: S) -> Result<S::Ok, S::Error> {
        let millis = time
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |since| since.as_millis());
        serializer.serialize_u64(u64::try_from(millis).unwrap_or(u64::MAX))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<SystemTime, D::Error> {
        let millis = Duration::from_millis(u64::deserialize(deserializer)?);
        // How late a time there can be is up to the system.
        SystemTime::UNIX_EPOCH
            .checked_add(millis)
            .ok_or_else(|| D::Error::custom("a time too far in the future"))
    }
}
