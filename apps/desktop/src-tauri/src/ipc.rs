//! What passes between the interface and the shell: the changes the interface asks for
//! and the views it gets back. `src/lib/ipc.ts` has the same shapes in TypeScript.

use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use opendict_core::{IndexState, Library, OpenError, Suggestion, Suggestions, WordBooks};
use serde::{Deserialize, Serialize};

/// Something the reader keeps, as it was at one moment. The answers to a window's commands
/// and the events that tell it of changes elsewhere reach it by different ways, so not
/// always in order: of two, the one with the higher `revision` is the later.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Stamped<T> {
    pub revision: u64,
    pub value: T,
}

impl<T> Stamped<T> {
    /// To be called while what `value` was read from is still locked: whatever is read
    /// after the next change then has a higher revision.
    pub fn now(value: T) -> Stamped<T> {
        static LAST: AtomicU64 = AtomicU64::new(0);
        Stamped {
            revision: LAST.fetch_add(1, Ordering::SeqCst) + 1,
            value,
        }
    }
}

impl<T> Deref for Stamped<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.value
    }
}

/// A change to the Library that needs no scan.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LibraryChange {
    /// Enables or disables Dictionaries.
    Enable {
        ids: Vec<String>,
        enabled: bool,
    },
    /// Moves a Dictionary to just before another one (`null`: to the end), in the order of
    /// a Group or (`null`) in Library order.
    Place {
        group: Option<String>,
        id: String,
        before: Option<String>,
    },
    CreateGroup {
        name: String,
    },
    RenameGroup {
        id: String,
        name: String,
    },
    DeleteGroup {
        id: String,
    },
    /// Puts Dictionaries into a Group or takes them out.
    SetInGroup {
        group: String,
        ids: Vec<String>,
        member: bool,
    },
    /// Chooses the Current Group; `null` is the whole Library.
    SetCurrentGroup {
        group: Option<String>,
    },
    /// Takes the last of these changes back.
    Undo,
}

/// A change to the Word Books.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum WordBooksChange {
    /// Saves a word to the chosen Word Book, unless it is there already. With no Word Book
    /// yet, one called `new_book_name` is made for it.
    Save {
        headword: String,
        dictionary_id: String,
        dictionary_title: String,
        new_book_name: String,
    },
    Create {
        name: String,
    },
    Rename {
        id: u64,
        name: String,
    },
    Delete {
        id: u64,
    },
    /// Chooses the Word Book new words go into.
    Choose {
        id: u64,
    },
    Remove {
        id: u64,
        headword: String,
    },
    /// A blank note is no note.
    SetNote {
        id: u64,
        headword: String,
        note: String,
    },
    /// Takes the last change back.
    Undo,
}

/// A change to History.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HistoryChange {
    /// A committed Lookup (Enter, a click, a followed link).
    Record {
        headword: String,
    },
    Forget {
        headword: String,
    },
    Clear,
    /// Takes the last change back.
    Undo,
}

/// What the Dictionaries say about a headword.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct AnswersView {
    pub entries: Vec<EntryView>,
    /// The Dictionaries that could not be read.
    pub failures: Vec<AnswerFailureView>,
}

/// An Entry as the interface receives it. Its HTML never passes through the interface:
/// the frame loads it from the Entry scheme at `src`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryView {
    pub dictionary_id: String,
    pub dictionary_title: String,
    /// The Entry document's URL, for a sandboxed frame.
    pub src: String,
    /// Whether the reader allowed this Dictionary network access.
    pub allow_network: bool,
    /// The first audio the Entry offers, as the path of its `sound://` link, for the
    /// Pronounce action. The interface plays it from the Dictionary's prefix at `src`.
    pub sound: Option<String>,
    /// How the headword is said, where the Entry shows that plainly. Plain text.
    pub pronunciation: Option<String>,
    /// In the dark theme, whether the Entry keeps its Dictionary's own white page rather
    /// than being recoloured.
    pub as_authored: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerFailureView {
    pub dictionary_title: String,
    pub reason: String,
}

/// What the headword column offers for a query: the Lookup result shape settled by the
/// prototype (`design/prototype/core.js`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionsView {
    pub items: Vec<SuggestionView>,
    pub lemma: Option<LemmaView>,
    pub near: bool,
    pub miss: bool,
    pub browse: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SuggestionView {
    pub headword: String,
    /// How many enabled Dictionaries file the headword.
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LemmaView {
    pub from: String,
    pub to: String,
}

impl From<Suggestion> for SuggestionView {
    fn from(suggestion: Suggestion) -> SuggestionView {
        SuggestionView {
            headword: suggestion.headword,
            count: suggestion.count,
        }
    }
}

impl From<Suggestions> for SuggestionsView {
    fn from(suggestions: Suggestions) -> SuggestionsView {
        SuggestionsView {
            items: suggestions.items.into_iter().map(Into::into).collect(),
            lemma: suggestions.lemma.map(|lemma| LemmaView {
                from: lemma.from,
                to: lemma.to,
            }),
            near: suggestions.near,
            miss: suggestions.miss,
            browse: suggestions.browse,
        }
    }
}

/// Another Group (`None`: the whole Library) that has a word the Current Group lacks, and
/// the headword it offers for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ElsewhereView {
    pub group: Option<String>,
    pub headword: String,
}

/// The Library as the Library view shows it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryView {
    pub folders: Vec<FolderView>,
    /// Every Dictionary, enabled or not, in Library order.
    pub dictionaries: Vec<DictionaryView>,
    pub failures: Vec<FailureView>,
    /// The Dictionary being indexed right now, if any.
    pub indexing: Option<IndexingView>,
    /// Why the Library could not be loaded at all, if it could not.
    pub problem: Option<String>,
    /// The reader's Groups, in the order they were created.
    pub groups: Vec<GroupView>,
    /// The key of the Group Lookups run against; `None` for the whole Library.
    pub current_group: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GroupView {
    pub id: String,
    pub name: String,
    /// Keys of its Dictionaries, in Group order.
    pub dictionaries: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderView {
    pub path: PathBuf,
    pub dictionary_count: usize,
    /// Its subfolders that could not be read.
    pub unreadable: Vec<PathBuf>,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DictionaryView {
    pub id: String,
    pub title: String,
    pub path: PathBuf,
    pub entry_count: usize,
    /// Bytes, all of the Dictionary's files together.
    pub size: u64,
    pub enabled: bool,
    pub index: IndexView,
}

/// Whether a Dictionary's index is built.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", content = "detail", rename_all = "camelCase")]
pub enum IndexView {
    Ready,
    Pending,
    Failed(String),
}

/// Indexing in progress: one Dictionary at a time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexingView {
    pub dictionary_id: String,
    pub title: String,
    /// Headwords read so far, out of `total`.
    pub done: usize,
    pub total: usize,
    /// Dictionaries waiting after this one.
    pub waiting: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FailureView {
    pub path: PathBuf,
    pub reason: FailureReason,
}

/// Why a Dictionary did not open, as a kind the interface words in the reader's language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum FailureReason {
    Unreadable(String),
    NotADictionary,
    UnsupportedVersion(String),
    Damaged,
    NeedsRegistrationCode,
    WrongRegistrationCode,
    Unsupported(String),
}

impl From<&OpenError> for FailureReason {
    fn from(error: &OpenError) -> FailureReason {
        match error {
            OpenError::Unreadable(detail) => FailureReason::Unreadable(detail.clone()),
            OpenError::NotADictionary => FailureReason::NotADictionary,
            OpenError::UnsupportedVersion(version) => {
                FailureReason::UnsupportedVersion(version.clone())
            }
            OpenError::Damaged => FailureReason::Damaged,
            OpenError::NeedsRegistrationCode => FailureReason::NeedsRegistrationCode,
            OpenError::WrongRegistrationCode => FailureReason::WrongRegistrationCode,
            OpenError::Unsupported(feature) => FailureReason::Unsupported(feature.clone()),
            other => FailureReason::Unsupported(other.to_string()),
        }
    }
}

impl LibraryView {
    pub fn of(library: &Library, indexing: Option<IndexingView>) -> LibraryView {
        let folders = library.folders().iter().map(|folder| FolderView {
            path: folder.path.clone(),
            dictionary_count: folder.dictionary_count,
            unreadable: folder.unreadable.clone(),
            problem: folder.problem.clone(),
        });
        let dictionaries = library.dictionaries().map(|dictionary| DictionaryView {
            id: dictionary.id.clone(),
            title: dictionary.title.clone(),
            path: dictionary.path.clone(),
            entry_count: dictionary.entry_count,
            size: dictionary.size,
            enabled: dictionary.enabled,
            index: match &dictionary.index {
                IndexState::Ready => IndexView::Ready,
                IndexState::Pending => IndexView::Pending,
                IndexState::Failed(reason) => IndexView::Failed(reason.clone()),
            },
        });
        let failures = library.failures().iter().map(|failure| FailureView {
            path: failure.path.clone(),
            reason: (&failure.reason).into(),
        });
        let groups = library.groups().into_iter().map(|group| GroupView {
            id: group.id,
            name: group.name,
            dictionaries: group.dictionaries,
        });
        LibraryView {
            folders: folders.collect(),
            dictionaries: dictionaries.collect(),
            failures: failures.collect(),
            indexing,
            problem: None,
            groups: groups.collect(),
            current_group: library.current_group().map(str::to_owned),
        }
    }
}

/// Why a registration code was not accepted, as a kind the interface words in the
/// reader's language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum RegisterError {
    /// The code or the e-mail does not unlock the Dictionary.
    WrongCode,
    /// Only an e-mail was entered, and the Dictionary does not carry its code.
    CodeNeeded,
    /// Anything else (the Library could not be saved, the file went away...).
    Failed(String),
}

/// Every Word Book, and which one new words go into.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WordBooksView {
    /// In the order they were made.
    pub books: Vec<WordBookView>,
    pub current: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WordBookView {
    pub id: u64,
    pub name: String,
    /// Newest first.
    pub words: Vec<SavedWordView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWordView {
    pub headword: String,
    pub dictionary_id: String,
    pub dictionary_title: String,
    pub note: Option<String>,
    /// Milliseconds since 1970-01-01 UTC.
    pub added: u64,
}

impl From<&WordBooks> for WordBooksView {
    fn from(books: &WordBooks) -> WordBooksView {
        let word = |word: &opendict_core::SavedWord| SavedWordView {
            headword: word.headword.clone(),
            dictionary_id: word.saved_from.dictionary_id.clone(),
            dictionary_title: word.saved_from.dictionary_title.clone(),
            note: word.note.clone(),
            added: word.added.duration_since(UNIX_EPOCH).map_or(0, |since| {
                u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
            }),
        };
        let book = |book: &opendict_core::WordBook| WordBookView {
            id: book.id.0,
            name: book.name.clone(),
            words: book.words.iter().map(word).collect(),
        };
        WordBooksView {
            books: books.books().iter().map(book).collect(),
            current: books.current().map(|book| book.id.0),
        }
    }
}

/// Where the reader's data is kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDirectoryView {
    pub path: PathBuf,
    /// Whether it is where a new reader's data starts.
    pub is_default: bool,
    /// Why it cannot be used, if it cannot (it may be on a drive that is not there).
    pub problem: Option<String>,
}

/// Why the data directory did not move, as a kind the interface words in the reader's
/// language.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum DataDirectoryError {
    /// The folder already holds OpenDict data, which the reader may use instead.
    HoldsData(PathBuf),
    /// Anything else; the data stayed where it was.
    Failed(String),
}
