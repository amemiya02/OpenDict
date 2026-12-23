//! The data directory: the one folder all of a reader's data lives in, which the reader
//! can move as a whole (for example into a synced folder).
//!
//! The app's home folder (the platform's folder for the app's data) is where the data
//! directory starts. Once it has been moved, a small file in the home folder says where
//! it went; that file and the [mark](own_mark) by which the app knows its own moves are the
//! only things it keeps outside the data directory.
//!
//! A move copies everything first and switches over only once the copy is complete and
//! on disk; the old copy is removed last. A move that fails, is cancelled or is cut short
//! leaves the reader's data where it was.

use std::hash::{BuildHasher, Hasher, RandomState};
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::json_file::{name_before_damage, patiently, write_whole};

/// The names, inside the data directory, that the reader's data is kept under. Together
/// with the damaged files [set aside](crate::JsonFile::load) beside them, that is what
/// moves: anything else in the folder is not OpenDict's and is never touched.
const DATA: [&str; 7] = [
    "library.json",
    "registrations.json",
    "indexes",
    "preferences.json",
    "history.json",
    "word-books.json",
    // The desktop shell's Mini Window settings (global shortcuts, clipboard watching).
    "mini-window.json",
];

/// The file in the home folder that says where the data directory is, once it has moved.
const POINTER: &str = "data-directory.json";

/// The file that says the OpenDict data beside it is not anyone's data: a move into the
/// folder has not finished, or a move out of it has and left something behind. It holds the
/// [mark](own_mark) of the computer whose move it is.
const MOVING: &str = ".opendict-moving";

/// The file in the home folder that this computer's [mark](own_mark) is kept in.
const MARK: &str = "data-directory-mark";

/// The folder the reader's Library record, registrations, indexes, preferences, History
/// and Word Books are kept in.
#[derive(Debug, Clone)]
pub struct DataDirectory {
    home: PathBuf,
    path: PathBuf,
}

/// How far a move has got, in bytes copied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MoveProgress {
    pub done: u64,
    pub total: u64,
}

/// A finished move.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Relocation {
    /// What could not be removed from the old place after the data was safely in the new
    /// one. The data in the new place is complete either way.
    pub left_behind: Vec<PathBuf>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pointer {
    path: PathBuf,
}

impl DataDirectory {
    /// The data directory the app uses, given its home: the platform's folder for the
    /// app's data.
    pub fn locate(home: &Path) -> Result<DataDirectory> {
        let pointer = home.join(POINTER);
        let path = match std::fs::read_to_string(&pointer) {
            Ok(text) => {
                serde_json::from_str::<Pointer>(&text)
                    .map_err(|error| failed(&pointer, error))?
                    .path
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => home.to_owned(),
            Err(error) => return Err(failed(&pointer, error)),
        };
        // The home folder is made when something is first saved; a folder the data was
        // moved to must still be there.
        if path != home && !path.is_dir() {
            return Err(Error::DataDirectoryMissing(path));
        }
        // A move into this folder finished, but stopped before it could say so.
        let _ = unmark(&path);
        Ok(DataDirectory {
            home: home.to_owned(),
            path,
        })
    }

    /// Where the data directory is.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Whether the data directory is in the home folder, where a new reader's data starts.
    pub fn is_default(&self) -> bool {
        self.path == self.home
    }

    /// The file the Library is recorded in. Registrations and indexes are kept beside it.
    pub fn library_file(&self) -> PathBuf {
        self.path.join("library.json")
    }

    /// The file per-Dictionary preferences are kept in.
    pub fn preferences_file(&self) -> PathBuf {
        self.path.join("preferences.json")
    }

    /// The file History is kept in.
    pub fn history_file(&self) -> PathBuf {
        self.path.join("history.json")
    }

    /// The file Word Books are kept in.
    pub fn word_books_file(&self) -> PathBuf {
        self.path.join("word-books.json")
    }

    /// Moves the reader's data into the folder `to` (made if it does not exist) and uses
    /// it from then on, here and at every later start.
    ///
    /// Nothing may have the data's files open meanwhile: drop the Library, History,
    /// Word Books and preferences first, and load them again from the new place.
    ///
    /// `progress` hears how far the copy has got and may cancel it; `None` means it was
    /// cancelled and the data stayed where it was. On an error the data stays where it was
    /// too.
    pub fn relocate(
        &mut self,
        to: &Path,
        progress: &mut dyn FnMut(MoveProgress) -> ControlFlow<()>,
    ) -> Result<Option<Relocation>> {
        // Kept as given, apart from being made absolute, so it reads as the reader chose it.
        let to = &std::path::absolute(to).map_err(|error| failed(to, error))?;
        let here = resolve(&self.path);
        let there = resolve(to);
        if there == here {
            return Ok(Some(Relocation::default()));
        }
        if there.starts_with(&here) {
            return Err(failed(to, "it is inside the data directory"));
        }
        let mark = own_mark(&self.home).map_err(|error| failed(&self.home, error))?;
        let marked = std::fs::read_to_string(to.join(MOVING));
        if marked.is_ok_and(|marked| marked == mark || there == resolve(&self.home)) {
            // An earlier move of ours into this folder was cut short, or left this behind;
            // it is not anyone's data. Beside another computer's mark it may well be: a
            // synced folder can hold on to the mark of a move that has long finished.
            clear_unfinished(to).map_err(|error| failed(to, error))?;
        }
        if !data_in(to).map_err(|error| failed(to, error))?.is_empty() {
            return Err(Error::DataDirectoryHoldsData(to.to_owned()));
        }
        let present = data_in(&self.path).map_err(|error| failed(&self.path, error))?;
        let made = !to.exists();
        std::fs::create_dir_all(to).map_err(|error| failed(to, error))?;
        // Marks everything copied as unfinished until the move is done, so a move cut
        // short is recognised (and cleared) when the folder is chosen again.
        if let Err(error) = write_whole(&to.join(MOVING), mark.as_bytes()) {
            undo(to, made);
            return Err(failed(to, error));
        }

        let mut copy = Copy {
            done: 0,
            total: present.iter().map(|name| size(&self.path.join(name))).sum(),
            progress,
        };
        let mut outcome = Ok(ControlFlow::Continue(()));
        for name in &present {
            outcome = copy.entry(&self.path.join(name), &to.join(name));
            if !matches!(outcome, Ok(ControlFlow::Continue(()))) {
                break;
            }
        }
        let switched = match outcome {
            Ok(ControlFlow::Continue(())) => point(&self.home, to),
            Ok(ControlFlow::Break(())) => {
                undo(to, made);
                return Ok(None);
            }
            Err(error) => Err(error),
        };
        if let Err(error) = switched {
            undo(to, made);
            return Err(error);
        }
        // The data is in its new place from here on; the marker only says so twice.
        let _ = unmark(to);

        // The old copy goes last. It is marked first, so whatever of it cannot be removed
        // now is known for a leftover and never stops the data moving back.
        let old = std::mem::replace(&mut self.path, to.to_owned());
        let _ = write_whole(&old.join(MOVING), mark.as_bytes());
        let left_behind: Vec<PathBuf> = present
            .iter()
            .map(|name| old.join(name))
            .filter(|path| remove(path).is_err())
            .collect();
        if left_behind.is_empty() {
            let _ = unmark(&old);
        }
        Ok(Some(Relocation { left_behind }))
    }

    /// Uses the data already in `folder` (made if it does not exist, to start afresh
    /// there) from now on, given the app's home. The data in use until now is left as it
    /// was, wherever it is. This is how a second computer takes up data from a synced
    /// folder, and how a reader whose data directory has gone chooses another.
    pub fn use_folder(home: &Path, folder: &Path) -> Result<DataDirectory> {
        let folder = &std::path::absolute(folder).map_err(|error| failed(folder, error))?;
        std::fs::create_dir_all(folder).map_err(|error| failed(folder, error))?;
        // The reader chose what is here, even a copy that never finished or one left
        // behind: it is used as it is, never cleared.
        point(home, folder)?;
        DataDirectory::locate(home)
    }
}

/// The mark of the app in `home`, by which it tells a move of its own from another
/// computer's: a random name, made up the first time it is needed.
fn own_mark(home: &Path) -> std::io::Result<String> {
    let file = home.join(MARK);
    match std::fs::read_to_string(&file) {
        Ok(mark) if !mark.is_empty() => return Ok(mark),
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    // The standard library's hash keys are the randomness it has.
    let random = || RandomState::new().build_hasher().finish();
    let mark = format!("{:016x}{:016x}", random(), random());
    write_whole(&file, mark.as_bytes())?;
    Ok(mark)
}

/// Takes the marker out of `folder`, if there is one.
fn unmark(folder: &Path) -> std::io::Result<()> {
    patiently(|| match std::fs::remove_file(folder.join(MOVING)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    })
}

/// Records in the app's `home` that the data directory is `to`, in one step.
fn point(home: &Path, to: &Path) -> Result<()> {
    let pointer = home.join(POINTER);
    if resolve(to) == resolve(home) {
        return match std::fs::remove_file(&pointer) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(failed(&pointer, error)),
        };
    }
    let text = serde_json::to_string_pretty(&Pointer {
        path: to.to_owned(),
    })
    .expect("the pointer serialises");
    write_whole(&pointer, text.as_bytes()).map_err(|error| failed(&pointer, error))
}

/// A copy in progress, reporting as it goes.
struct Copy<'a> {
    done: u64,
    total: u64,
    progress: &'a mut dyn FnMut(MoveProgress) -> ControlFlow<()>,
}

impl Copy<'_> {
    /// Copies the file or folder `from` to `to`, each file flushed to disk.
    fn entry(&mut self, from: &Path, to: &Path) -> Result<ControlFlow<()>> {
        let metadata = std::fs::metadata(from).map_err(|error| failed(from, error))?;
        if metadata.is_dir() {
            std::fs::create_dir(to).map_err(|error| failed(to, error))?;
            let mut children: Vec<_> = std::fs::read_dir(from)
                .map_err(|error| failed(from, error))?
                .map(|child| child.map(|child| child.file_name()))
                .collect::<std::io::Result<_>>()
                .map_err(|error| failed(from, error))?;
            children.sort();
            for child in children {
                if self.entry(&from.join(&child), &to.join(&child))?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
            }
            return Ok(ControlFlow::Continue(()));
        }
        std::fs::copy(from, to).map_err(|error| failed(from, error))?;
        // Flushing needs write access on Windows.
        std::fs::OpenOptions::new()
            .write(true)
            .open(to)
            .and_then(|file| file.sync_all())
            .map_err(|error| failed(to, error))?;
        self.done += metadata.len();
        Ok((self.progress)(MoveProgress {
            done: self.done,
            total: self.total,
        }))
    }
}

/// The names in `folder` that are the reader's data, damaged files set aside included.
fn data_in(folder: &Path) -> std::io::Result<Vec<String>> {
    let is_data = |name: &str| {
        DATA.contains(&name) || name_before_damage(name).is_some_and(|name| DATA.contains(&&*name))
    };
    let children = match std::fs::read_dir(folder) {
        // The home folder is made when something is first saved.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        children => children?,
    };
    let mut names = Vec::new();
    for child in children {
        // A name that is not Unicode is none of ours.
        if let Ok(name) = child?.file_name().into_string()
            && is_data(&name)
        {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// `path` with links and `..` resolved, as far as it exists, so two spellings of one
/// folder compare equal.
fn resolve(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut existing = path;
    loop {
        if let Ok(resolved) = existing.canonicalize() {
            return rest
                .iter()
                .rev()
                .fold(resolved, |path, name| path.join(name));
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                existing = parent;
            }
            _ => return path.to_owned(),
        }
    }
}

/// The bytes in the file or folder at `path`.
fn size(path: &Path) -> u64 {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => std::fs::read_dir(path)
            .map(|children| {
                children
                    .filter_map(|child| child.ok())
                    .map(|child| size(&child.path()))
                    .sum()
            })
            .unwrap_or(0),
        Ok(metadata) => metadata.len(),
        Err(_) => 0,
    }
}

fn remove(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

/// Removes what an unfinished move copied into `folder`, and the marker last.
fn clear_unfinished(folder: &Path) -> std::io::Result<()> {
    for name in data_in(folder)? {
        remove(&folder.join(name))?;
    }
    unmark(folder)
}

/// Takes back a move into `folder` that did not finish, as far as it can: what was
/// copied, and the folder itself if the move `made` it.
fn undo(folder: &Path, made: bool) {
    if clear_unfinished(folder).is_ok() && made {
        let _ = std::fs::remove_dir(folder);
    }
}

fn failed(path: &Path, error: impl std::fmt::Display) -> Error {
    Error::DataDirectory {
        path: path.to_owned(),
        reason: error.to_string(),
    }
}
