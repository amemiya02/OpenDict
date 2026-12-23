//! OpenDict's core: the Library and Lookup, with no user interface and no network access.
//!
//! The core reads Dictionaries through the [`DictionaryFormat`] interface, so Lookup
//! never depends on a particular file format. Each Dictionary is indexed once (see
//! [`Library::index_jobs`]); Lookup and the headword column read the index.

mod answering;
mod data_directory;
mod error;
mod format;
mod history;
mod index;
mod indexing;
mod json_file;
mod lemma;
mod library;
mod markup;
mod merge;
mod near;
mod normalization;
mod pattern;
mod preferences;
mod pronunciation;
mod registrations;
mod scan;
mod signature;
mod word_books;

pub use answering::{AnswerFailure, Answers, Entry, Lemma, Suggestion, Suggestions};
pub use data_directory::{DataDirectory, MoveProgress, Relocation};
pub use error::{Error, Result};
pub use format::{
    DictionaryFormat, DictionaryReader, FormatError, Location, MdictFormat, OpenError, RawRecord,
    Registration,
};
pub use history::History;
pub use indexing::{BuiltIndex, IndexJob, IndexOutcome, IndexResult, IndexState};
pub use json_file::JsonFile;
pub use lemma::{BaseForm, base_forms};
pub use library::{DictionaryInfo, Elsewhere, Group, Library, LibraryFolder, OpenFailure};
pub use markup::without_resource_hints;
pub use preferences::{Appearance, AppearanceChange, Language, Preferences, Theme};
pub use pronunciation::pronunciation;
pub use scan::{Scan, Scanned};
pub use word_books::{ExportFormat, SavedFrom, SavedWord, WordBook, WordBookId, WordBooks};
