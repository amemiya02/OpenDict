use std::path::PathBuf;

/// Everything that can go wrong in the core.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// A file of the reader's (the Library record, preferences, Word Books, History, an
    /// export) could not be read or written.
    #[error("cannot read or write {}: {reason}", file.display())]
    File { file: PathBuf, reason: String },

    /// The Library Folder could not be read.
    #[error("cannot read the Library Folder {folder}: {source}")]
    LibraryFolder {
        folder: PathBuf,
        source: std::io::Error,
    },

    /// There is no Word Book with this id.
    #[error("there is no Word Book {0}")]
    UnknownWordBook(u64),

    /// The headword is not in the Word Book.
    #[error("{0} is not in the Word Book")]
    NotInWordBook(String),

    /// A Word Book needs a name that is not blank.
    #[error("a Word Book needs a name")]
    BlankWordBookName,

    /// The data directory, or a folder it was being moved to, could not be read or
    /// written.
    #[error("cannot use {path} for the data directory: {reason}")]
    DataDirectory { path: PathBuf, reason: String },

    /// The folder the data directory was to move to already holds OpenDict data, which a
    /// move would overwrite.
    #[error("{0} already holds OpenDict data")]
    DataDirectoryHoldsData(PathBuf),

    /// The data directory is not where it was last put (a removable or network drive may
    /// be missing).
    #[error("the data directory {0} cannot be found")]
    DataDirectoryMissing(PathBuf),

    /// No Dictionary in the Library has this key.
    #[error("no Dictionary in the Library has the key {0}")]
    UnknownDictionary(String),

    /// No Group has this key.
    #[error("no Group has the key {0}")]
    UnknownGroup(String),

    /// A Group name that is blank or already another Group's.
    #[error("a Group needs a name of its own: \"{0}\" is blank or taken")]
    GroupName(String),

    /// The registration code or e-mail entered does not unlock the Dictionary at this path.
    #[error("the registration code or e-mail does not unlock {0}")]
    WrongRegistration(PathBuf),

    /// Only an e-mail was entered, and the Dictionary at this path does not carry its
    /// registration code.
    #[error("{0} needs its registration code as well as the e-mail")]
    RegistrationCodeNeeded(PathBuf),

    /// A Dictionary failed while answering a Lookup.
    #[error("{dictionary}: {reason}")]
    Dictionary { dictionary: String, reason: String },
}

pub type Result<T> = std::result::Result<T, Error>;
