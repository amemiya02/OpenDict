//! Finding Dictionaries on disk: reading Library Folders, which files make up one
//! Dictionary, and the key that identifies it from one scan to the next. Nothing here
//! writes to a Library Folder.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::format::{DictionaryFormat, DictionaryReader, OpenError};
use crate::indexing::IndexState;
use crate::library::{DictionaryInfo, LibraryFolder, OpenFailure};
use crate::registrations::Registrations;

/// A scan of Library Folders, made by [`crate::Library::scan`] and its siblings. It holds
/// what it needs, so it runs (reading the folders and opening every Dictionary in them,
/// the slow part) without the Library; [`crate::Library::finish_scan`] puts the result in
/// place.
pub struct Scan {
    pub(crate) made: Made,
    pub(crate) folders: Vec<PathBuf>,
    pub(crate) formats: Vec<&'static dyn DictionaryFormat>,
    pub(crate) registrations: Registrations,
}

/// Which Library made a scan, and how many changes that Library had seen then.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Made {
    pub library: u64,
    pub generation: u64,
}

/// What a [`Scan`] found, for [`crate::Library::finish_scan`].
pub struct Scanned {
    pub(crate) made: Made,
    /// The Library Folders scanned.
    pub(crate) folders: Vec<LibraryFolder>,
    pub(crate) opened: Vec<Opened>,
    pub(crate) failures: Vec<OpenFailure>,
}

/// A Dictionary a scan opened.
pub(crate) struct Opened {
    pub info: DictionaryInfo,
    pub reader: Arc<dyn DictionaryReader>,
    pub stamp: Stamp,
}

impl Scan {
    /// Reads every Library Folder and opens every Dictionary found.
    pub fn run(self) -> Scanned {
        let mut scanned = Scanned {
            made: self.made,
            folders: Vec::new(),
            opened: Vec::new(),
            failures: Vec::new(),
        };
        // Library Folders may overlap; a Dictionary joins the Library once.
        let mut seen = HashSet::new();
        for path in &self.folders {
            let mut folder = LibraryFolder {
                path: path.clone(),
                dictionary_count: 0,
                unreadable: Vec::new(),
                problem: None,
            };
            let mut units = Vec::new();
            if let Err(error) = self.gather(path, &mut units, &mut folder.unreadable) {
                folder.problem = Some(error.to_string());
            }
            units.sort_by(|(_, a), (_, b)| a.main.cmp(&b.main));
            folder.dictionary_count = units.len();
            scanned.folders.push(folder);
            for (format, unit) in units {
                let known = std::fs::canonicalize(&unit.main).unwrap_or_else(|_| unit.main.clone());
                if !seen.insert(known.clone()) {
                    continue;
                }
                match self.open(format, &unit, &known) {
                    Ok(opened) => scanned.opened.push(opened),
                    Err(reason) => scanned.failures.push(OpenFailure {
                        path: unit.main,
                        reason,
                    }),
                }
            }
        }
        scanned
    }

    /// Finds the Dictionaries in `folder` and its subfolders. A subfolder that cannot be
    /// read (`System Volume Information` in the root of a drive, say) goes to
    /// `unreadable`, and the others are read all the same.
    fn gather(
        &self,
        folder: &Path,
        units: &mut Vec<(&'static dyn DictionaryFormat, Unit)>,
        unreadable: &mut Vec<PathBuf>,
    ) -> std::io::Result<()> {
        let (mut files, mut subfolders) = (Vec::new(), Vec::new());
        for entry in std::fs::read_dir(folder)? {
            let entry = entry?;
            let file_type = entry.file_type()?;
            if file_type.is_dir() {
                subfolders.push(entry.path());
            } else if file_type.is_file() {
                files.push(entry.path());
            }
        }
        files.sort();
        let format_of = |file: &Path| self.formats.iter().find(|f| f.recognises(file)).copied();
        let mains: Vec<_> = files
            .iter()
            .filter_map(|file| Some((format_of(file)?, file)))
            .collect();
        for &(format, main) in &mains {
            units.push((format, Unit::gather(main, &files, mains.len() > 1)));
        }
        for subfolder in subfolders {
            if self.gather(&subfolder, units, unreadable).is_err() {
                unreadable.push(subfolder);
            }
        }
        Ok(())
    }

    fn open(
        &self,
        format: &'static dyn DictionaryFormat,
        unit: &Unit,
        known: &Path,
    ) -> Result<Opened, OpenError> {
        let unreadable = |error: std::io::Error| OpenError::Unreadable(error.to_string());
        let (id, stamp) = examine(&unit.main, known).map_err(unreadable)?;
        let reader = match self.registrations.get(&unit.main) {
            Some(registration) => format.open_registered(&unit.main, registration)?,
            None => format.open(&unit.main)?,
        };
        Ok(Opened {
            info: unit.describe(id, reader.as_ref()),
            reader: Arc::from(reader),
            stamp,
        })
    }
}

/// The files that make up one Dictionary, as found in a Library Folder.
pub(crate) struct Unit {
    pub main: PathBuf,
    /// The MDD resource files: `name.mdd`, then `name.1.mdd`, `name.2.mdd`, ...
    pub resources: Vec<PathBuf>,
    /// The stylesheets and scripts beside the main file that belong to it: all of them
    /// when it is alone in its folder, else those named after it (`name.css`,
    /// `name.night.css`), the rule `MdictReader` serves loose files by.
    pub companions: Vec<PathBuf>,
}

impl Unit {
    /// Gathers the files that belong with `main` from `files`, those of its folder;
    /// `shares_folder` says whether another Dictionary's main file is among them.
    fn gather(main: &Path, files: &[PathBuf], shares_folder: bool) -> Unit {
        let stem = main
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_lowercase())
            .unwrap_or_default();

        let mut resources = Vec::new();
        let mut companions = Vec::new();
        for file in files.iter().filter(|file| *file != main) {
            let name = file
                .file_name()
                .map(|name| name.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if let Some(part) = resource_part(&name, &stem) {
                resources.push((part, file.clone()));
            } else if (name.ends_with(".css") || name.ends_with(".js"))
                && (!shares_folder
                    || name
                        .strip_prefix(&stem)
                        .is_some_and(|rest| rest.starts_with('.')))
            {
                companions.push(file.clone());
            }
        }
        resources.sort();
        Unit {
            main: main.to_owned(),
            resources: resources.into_iter().map(|(_, file)| file).collect(),
            companions,
        }
    }

    /// What the Library shows of the Dictionary once opened; enabled until the Library's
    /// record says otherwise.
    fn describe(&self, id: String, reader: &dyn DictionaryReader) -> DictionaryInfo {
        let title = match reader.title().trim() {
            "" | PLACEHOLDER_TITLE => {
                let stem = self.main.file_stem().unwrap_or_default();
                stem.to_string_lossy().into_owned()
            }
            title => title.to_owned(),
        };
        let size = std::iter::once(&self.main)
            .chain(&self.resources)
            .chain(&self.companions)
            .filter_map(|file| std::fs::metadata(file).ok())
            .map(|metadata| metadata.len())
            .sum();
        DictionaryInfo {
            id,
            title,
            path: self.main.clone(),
            resources: self.resources.clone(),
            companions: self.companions.clone(),
            entry_count: reader.entry_count(),
            size,
            enabled: true,
            index: IndexState::Pending,
        }
    }
}

/// What MdxBuilder writes where its user gives a Dictionary no title: it names nothing, and
/// every such Dictionary has the same one.
const PLACEHOLDER_TITLE: &str = "Title (No HTML code allowed)";

/// For `name.mdd` the part number 0, for `name.3.mdd` 3; `None` for any other file.
fn resource_part(file_name: &str, stem: &str) -> Option<u32> {
    let rest = file_name.strip_prefix(stem)?.strip_suffix(".mdd")?;
    if rest.is_empty() {
        return Some(0);
    }
    let number = rest.strip_prefix('.')?;
    if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    number.parse().ok()
}

/// How many leading bytes of the main file make up its content signature. For MDict this
/// covers the header, which names the Dictionary and changes with each edition.
const SIGNATURE_BYTES: u64 = 4096;

/// What a Dictionary's index records about the file it was built from. When any of it
/// changes, the index is built again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stamp {
    pub size: u64,
    /// Modification time since the Unix epoch.
    pub modified_seconds: i64,
    pub modified_nanos: u32,
    /// A hash of the file's first bytes, which hold its header.
    pub signature: u64,
}

/// The key a Dictionary keeps across rescans, and the stamp of `main` as it is on disk now.
///
/// The key is derived from the file's path (`known`, made canonical) plus a content
/// signature, so the same file keeps its key and a different Dictionary put at the same
/// path gets a new one.
fn examine(main: &Path, known: &Path) -> std::io::Result<(String, Stamp)> {
    let metadata = std::fs::metadata(main)?;
    let (modified_seconds, modified_nanos) = match metadata.modified() {
        Ok(time) => match time.duration_since(std::time::UNIX_EPOCH) {
            Ok(after) => (after.as_secs() as i64, after.subsec_nanos()),
            Err(before) => (
                -(before.duration().as_secs() as i64),
                before.duration().subsec_nanos(),
            ),
        },
        Err(_) => (0, 0),
    };
    let mut head = Vec::new();
    std::fs::File::open(main)?
        .take(SIGNATURE_BYTES)
        .read_to_end(&mut head)?;
    let mut hash = Fnv1a::new();
    hash.write(&head);
    let stamp = Stamp {
        size: metadata.len(),
        modified_seconds,
        modified_nanos,
        signature: hash.finish(),
    };
    let mut key = Fnv1a::new();
    key.write(known.to_string_lossy().as_bytes());
    key.write(&[0]);
    key.write(&head);
    Ok((format!("{:016x}", key.finish()), stamp))
}

/// 64-bit FNV-1a: tiny, and stable across Rust releases (unlike `DefaultHasher`), which
/// matters because keys are stored.
struct Fnv1a(u64);

impl Fnv1a {
    fn new() -> Self {
        Fnv1a(0xcbf2_9ce4_8422_2325)
    }

    fn write(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 ^= u64::from(byte);
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }

    fn finish(&self) -> u64 {
        self.0
    }
}
