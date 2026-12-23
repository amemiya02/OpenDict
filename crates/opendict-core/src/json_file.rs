//! One JSON file holding one value: how everything of the reader's is kept.

use std::io::Write;
use std::ops::Deref;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::error::{Error, Result};

/// A value kept in a JSON file. Reading it is reading the value (`Deref`); the only way to
/// change it is [`JsonFile::change`], which writes the file first and changes the value
/// only once that worked, so the two never differ.
#[derive(Debug, Clone)]
pub struct JsonFile<T> {
    /// `None` keeps the value in memory only.
    file: Option<PathBuf>,
    value: T,
    /// The value before the last change, for [`JsonFile::undo`].
    previous: Option<T>,
    set_aside: Option<PathBuf>,
}

impl<T> Deref for JsonFile<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.value
    }
}

impl<T: Clone + Serialize> JsonFile<T> {
    /// A value kept in memory only.
    pub fn in_memory(value: T) -> JsonFile<T> {
        JsonFile {
            file: None,
            value,
            previous: None,
            set_aside: None,
        }
    }

    /// Makes `change` to the value and writes the file. When `change` fails, or the file
    /// cannot be written, the value stays as it was.
    pub fn change<R>(&mut self, change: impl FnOnce(&mut T) -> Result<R>) -> Result<R> {
        let mut value = self.value.clone();
        let result = change(&mut value)?;
        self.replace(value)?;
        Ok(result)
    }

    /// Makes `change` as [`JsonFile::change`] does, but leaves it out of what can be taken
    /// back: for what the app notes down by itself. [`JsonFile::undo`] still takes back the
    /// reader's last change, and that one only.
    pub fn amend(&mut self, change: impl Fn(&mut T)) -> Result<()> {
        let mut value = self.value.clone();
        change(&mut value);
        self.write(&value)?;
        self.value = value;
        if let Some(previous) = &mut self.previous {
            change(previous);
        }
        Ok(())
    }

    /// Takes the last change back, if there was one. Undoing twice makes it again.
    pub fn undo(&mut self) -> Result<()> {
        match self.previous.clone() {
            Some(previous) => self.replace(previous),
            None => Ok(()),
        }
    }

    fn replace(&mut self, value: T) -> Result<()> {
        self.write(&value)?;
        self.previous = Some(std::mem::replace(&mut self.value, value));
        Ok(())
    }

    fn write(&self, value: &T) -> Result<()> {
        if let Some(file) = &self.file {
            let text = serde_json::to_vec_pretty(value).map_err(|error| problem(file, error))?;
            write_whole(file, &text).map_err(|error| problem(file, error))?;
        }
        Ok(())
    }
}

impl<T: Clone + Default + Serialize + DeserializeOwned> JsonFile<T> {
    /// The value kept in `file`; the default when there is no such file yet.
    ///
    /// A file that is there but does not hold a `T` (a disk error, a sync conflict, a hand
    /// edit) must not lock the reader out: it is set aside under another name beside it,
    /// never deleted, and the value starts from its default. [`JsonFile::set_aside`] says
    /// so. A file that cannot be read at all is an error, and is left alone.
    pub fn load(file: &Path) -> Result<JsonFile<T>> {
        let mut loaded = JsonFile {
            file: Some(file.to_owned()),
            value: T::default(),
            previous: None,
            set_aside: None,
        };
        let bytes = match std::fs::read(file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(loaded),
            Err(error) => return Err(problem(file, error)),
        };
        match serde_json::from_slice(&bytes) {
            Ok(value) => loaded.value = value,
            // What is wrong with it is not passed on: the message could quote the file.
            Err(_) => {
                let aside = free_name(file);
                std::fs::rename(file, &aside).map_err(|error| problem(file, error))?;
                loaded.set_aside = Some(aside);
            }
        }
        Ok(loaded)
    }

    /// Where the file went when it was found damaged.
    pub fn set_aside(&self) -> Option<&Path> {
        self.set_aside.as_deref()
    }
}

/// `history.json` → `history.damaged.json`, or `history.damaged-2.json`, … if taken.
fn free_name(file: &Path) -> PathBuf {
    let stem = file.file_stem().unwrap_or_default().to_string_lossy();
    (1..)
        .map(|n| match n {
            1 => file.with_file_name(format!("{stem}.damaged.json")),
            n => file.with_file_name(format!("{stem}.damaged-{n}.json")),
        })
        .find(|candidate| !candidate.exists())
        .expect("some number is free")
}

/// The name of the file that was set aside as `name` (see [`free_name`]), if it was one.
pub(crate) fn name_before_damage(name: &str) -> Option<String> {
    let (stem, number) = name.strip_suffix(".json")?.rsplit_once(".damaged")?;
    let numbered = number
        .strip_prefix('-')
        .is_some_and(|n| n.parse::<u32>().is_ok());
    (number.is_empty() || numbered).then(|| format!("{stem}.json"))
}

/// Replaces `file` with `bytes` in one step, creating its folder if need be: whatever
/// happens meanwhile, the file is the old one or the new one, whole. On Unix only its
/// owner may read it. (On Windows the application data folder is private already.)
pub(crate) fn write_whole(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut name = file.file_name().unwrap_or_default().to_owned();
    name.push(".partial");
    let partial = file.with_file_name(name);
    // One left by a crash may have been made with looser permissions, which opening it
    // again would keep.
    match std::fs::remove_file(&partial) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut out = options.open(&partial)?;
    out.write_all(bytes)?;
    // On disk before it takes the old one's place, or a power cut could leave neither.
    out.sync_all()?;
    drop(out);
    patiently(|| std::fs::rename(&partial, file)).inspect_err(|_| {
        let _ = std::fs::remove_file(&partial);
    })
}

/// Replaces or removes a file. On Windows a virus scanner or a sync client that has just
/// opened it blocks that for a moment; it is worth waiting out.
pub(crate) fn patiently(change: impl Fn() -> std::io::Result<()>) -> std::io::Result<()> {
    const TRIES: u32 = if cfg!(windows) { 10 } else { 1 };
    let mut tries = 1;
    loop {
        match change() {
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied && tries < TRIES => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            result => return result,
        }
    }
}

fn problem(file: &Path, error: impl std::fmt::Display) -> Error {
    Error::File {
        file: file.to_owned(),
        reason: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(file: &Path) -> JsonFile<Vec<u32>> {
        JsonFile::load(file).unwrap()
    }

    fn set(kept: &mut JsonFile<Vec<u32>>, value: &[u32]) {
        kept.change(|numbers| {
            *numbers = value.to_vec();
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_damaged_file_is_set_aside_whole_and_the_value_starts_afresh() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("numbers.json");
        for (round, name) in ["numbers.damaged.json", "numbers.damaged-2.json"]
            .iter()
            .enumerate()
        {
            let damaged = format!("[1, 2, {round}");
            std::fs::write(&file, &damaged).unwrap();
            let mut kept = numbers(&file);
            assert!(kept.is_empty());
            assert_eq!(kept.set_aside(), Some(folder.path().join(name).as_path()));
            assert_eq!(name_before_damage(name).as_deref(), Some("numbers.json"));
            let aside = std::fs::read_to_string(folder.path().join(name)).unwrap();
            assert_eq!(aside, damaged);

            set(&mut kept, &[3]);
            assert_eq!(*numbers(&file), [3]);
            assert_eq!(numbers(&file).set_aside(), None);
        }
    }

    #[test]
    fn the_last_change_can_be_taken_back_and_that_is_kept_too() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("numbers.json");
        let mut kept = numbers(&file);
        kept.undo().unwrap();
        assert!(!file.exists(), "nothing to undo writes nothing");
        set(&mut kept, &[1, 2]);
        set(&mut kept, &[]);
        kept.undo().unwrap();
        assert_eq!(*kept, [1, 2]);
        assert_eq!(*numbers(&file), [1, 2]);
    }

    #[test]
    fn what_the_app_notes_down_is_not_what_is_taken_back() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("numbers.json");
        let mut kept = numbers(&file);
        set(&mut kept, &[1, 2]);
        set(&mut kept, &[]);
        kept.amend(|numbers| numbers.push(9)).unwrap();
        assert_eq!(*kept, [9]);
        kept.undo().unwrap();
        assert_eq!(*kept, [1, 2, 9]);
        assert_eq!(*numbers(&file), [1, 2, 9]);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_for_a_moment_is_still_replaced() {
        use std::os::windows::fs::OpenOptionsExt;
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("numbers.json");
        let mut kept = numbers(&file);
        set(&mut kept, &[1]);
        // As a virus scanner opens files: others may read it, not replace it.
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&file)
            .unwrap();
        assert!(std::fs::rename(&file, folder.path().join("elsewhere")).is_err());
        let holder = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(60));
            drop(held);
        });
        set(&mut kept, &[1, 2]);
        holder.join().unwrap();
        assert_eq!(*numbers(&file), [1, 2]);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_may_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("numbers.json");
        // One left by a crash, readable by anyone.
        std::fs::write(folder.path().join("numbers.json.partial"), "[").unwrap();
        set(&mut numbers(&file), &[1]);
        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
