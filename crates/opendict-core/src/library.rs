use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::answering::{Answering, Answers, Dictionary, Entry, Suggestion, Suggestions};
use crate::error::{Error, Result};
use crate::format::{DictionaryFormat, MdictFormat, OpenError, Registration};
use crate::index::{StoredIndex, index_key};
use crate::indexing::{Built, IndexJob, IndexOutcome, IndexResult, IndexState, index_file};
use crate::json_file::JsonFile;
use crate::pattern::Pattern;
use crate::registrations::Registrations;
use crate::scan::{Made, Scan, Scanned, Stamp};

/// Every Dictionary the reader has made available: the Dictionaries found in their
/// Library Folders, in Library order, each enabled or not.
///
/// A Library loaded from a file ([`Library::load`]) records its Library Folders, order,
/// enabled states, Groups and Current Group there with every change, and keeps the
/// registration codes the reader enters in `registrations.json` beside it. A change that
/// cannot be recorded is not made. Dictionary files are only ever read.
pub struct Library {
    /// Where indexes are stored: `indexes` beside the Library file. `None` for a Library
    /// kept only in memory, whose indexes are built in memory as it opens.
    index_folder: Option<PathBuf>,
    formats: Vec<&'static dyn DictionaryFormat>,
    record: JsonFile<Record>,
    registrations: Registrations,
    folders: Vec<LibraryFolder>,
    dictionaries: Vec<Dictionary>,
    failures: Vec<OpenFailure>,
    /// A scan made before a change is not put in place after it.
    made: Made,
}

/// What the Library keeps between starts.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Record {
    folders: Vec<PathBuf>,
    /// Dictionary keys in Library order. Keys of Dictionaries not found right now stay
    /// where they are, so a Dictionary on a drive that is briefly missing keeps its place.
    order: Vec<String>,
    disabled: Vec<String>,
    /// The reader's Groups, in the order they were created. Their Dictionaries that are
    /// not found right now keep their places too.
    groups: Vec<Group>,
    /// The Group Lookups run against; none means the whole Library.
    current_group: Option<String>,
}

/// A named, ordered subset of the Library. A Dictionary may belong to several Groups,
/// with its own place in each.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    /// The Group's key. It stays the same when the Group is renamed.
    pub id: String,
    pub name: String,
    /// The keys of its Dictionaries, in Group order.
    pub dictionaries: Vec<String>,
}

/// A Library Folder and what was found in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LibraryFolder {
    pub path: PathBuf,
    /// How many Dictionaries were found in it, including any that failed to open.
    pub dictionary_count: usize,
    /// Its subfolders that could not be read. What the others hold is in the Library.
    pub unreadable: Vec<PathBuf>,
    /// Why the folder itself could not be read, if it could not.
    pub problem: Option<String>,
}

/// What the Library knows about one of its Dictionaries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DictionaryInfo {
    /// The Dictionary's key. It stays the same across rescans and restarts.
    pub id: String,
    /// The title from the Dictionary's header, or its file name when the header has none.
    pub title: String,
    /// The Dictionary's main file (the MDX).
    pub path: PathBuf,
    /// Its resource files (`name.mdd`, `name.1.mdd`, ...), in order.
    pub resources: Vec<PathBuf>,
    /// The stylesheets and scripts beside the main file.
    pub companions: Vec<PathBuf>,
    /// How many Entries it files.
    pub entry_count: usize,
    /// The size of all its files together, in bytes.
    pub size: u64,
    /// Whether it answers Lookups.
    pub enabled: bool,
    /// Whether its index is built. Only a Dictionary whose index is ready answers.
    pub index: IndexState,
}

/// A Dictionary file that was found but could not be opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFailure {
    pub path: PathBuf,
    pub reason: OpenError,
}

/// Another set of Dictionaries that has the word the Current Group lacks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Elsewhere {
    /// The Group's key, or `None` for the whole Library.
    pub group: Option<String>,
    /// The headword that set offers for the query.
    pub headword: String,
}

/// Each Library gets its own number, so a scan is never finished on another Library.
static LIBRARIES: AtomicU64 = AtomicU64::new(0);

impl Library {
    /// The Library recorded in `file`, with its Library Folders scanned. A missing file is
    /// an empty Library; the file is written on the first change.
    ///
    /// Indexes are stored in the folder `indexes` beside `file`. A Dictionary whose
    /// stored index is missing or out of date is [`IndexState::Pending`] until its index
    /// is built: see [`Library::index_jobs`].
    pub fn load(file: &Path) -> Result<Library> {
        Self::load_with(file, &[&MdictFormat])
    }

    /// Like [`Library::load`], reading only the given formats.
    pub fn load_with(file: &Path, formats: &[&'static dyn DictionaryFormat]) -> Result<Library> {
        let mut library = Library {
            index_folder: Some(file.with_file_name("indexes")),
            registrations: JsonFile::load(&file.with_file_name("registrations.json"))?,
            ..Library::new(JsonFile::load(file)?, formats)
        };
        library.rescan()?;
        Ok(library)
    }

    /// A Library of the one Library Folder `folder`, kept only in memory. Every
    /// Dictionary is indexed (in memory) before it is returned, and again on a rescan.
    pub fn open(folder: &Path) -> Result<Library> {
        Self::open_with(folder, &[&MdictFormat])
    }

    /// Like [`Library::open`], reading only the given formats.
    pub fn open_with(folder: &Path, formats: &[&'static dyn DictionaryFormat]) -> Result<Library> {
        readable(folder)?;
        let record = JsonFile::in_memory(Record {
            folders: vec![folder.to_owned()],
            ..Record::default()
        });
        let mut library = Library::new(record, formats);
        library.rescan()?;
        Ok(library)
    }

    fn new(record: JsonFile<Record>, formats: &[&'static dyn DictionaryFormat]) -> Library {
        Library {
            index_folder: None,
            formats: formats.to_vec(),
            record,
            registrations: JsonFile::in_memory(Default::default()),
            folders: Vec::new(),
            dictionaries: Vec::new(),
            failures: Vec::new(),
            made: Made {
                library: LIBRARIES.fetch_add(1, Ordering::Relaxed),
                generation: 0,
            },
        }
    }

    /// Files of the Library found damaged as it loaded, by the names they were given when
    /// they were set aside.
    pub fn set_aside(&self) -> impl Iterator<Item = &Path> {
        self.record
            .set_aside()
            .into_iter()
            .chain(self.registrations.set_aside())
    }

    /// The Library Folders, in the order they were added.
    pub fn folders(&self) -> &[LibraryFolder] {
        &self.folders
    }

    /// Adds a Library Folder: every Dictionary inside it, including in subfolders, joins
    /// the Library. Adding a folder that is already there changes nothing.
    pub fn add_folder(&mut self, folder: &Path) -> Result<()> {
        if let Some(scan) = self.scan_with_folder(folder)? {
            self.finish_scan(scan.run())?;
        }
        Ok(())
    }

    /// Removes a Library Folder: its Dictionaries leave the Library. Nothing is deleted
    /// from disk.
    pub fn remove_folder(&mut self, folder: &Path) -> Result<()> {
        let scan = self.scan_without_folder(folder);
        self.finish_scan(scan.run())?;
        Ok(())
    }

    /// Scans every Library Folder again, so Dictionaries added or removed on disk since the
    /// last scan join or leave the Library. Dictionaries already known keep their key,
    /// place and enabled state.
    ///
    /// To scan without holding the Library, use [`Library::scan`], run it, and hand the
    /// result to [`Library::finish_scan`].
    pub fn rescan(&mut self) -> Result<()> {
        let scanned = self.scan().run();
        self.finish_scan(scanned)?;
        Ok(())
    }

    /// A scan of the Library Folders as they are now, to run with [`Scan::run`] while the
    /// Library goes on answering, then hand to [`Library::finish_scan`].
    pub fn scan(&self) -> Scan {
        self.scan_of(self.record.folders.clone())
    }

    /// A scan of the Library Folders with `folder` added, or `None` if it is one already.
    /// Fails if `folder` cannot be read.
    pub fn scan_with_folder(&self, folder: &Path) -> Result<Option<Scan>> {
        readable(folder)?;
        if self.record.folders.iter().any(|known| known == folder) {
            return Ok(None);
        }
        let mut folders = self.record.folders.clone();
        folders.push(folder.to_owned());
        Ok(Some(self.scan_of(folders)))
    }

    /// A scan of the Library Folders with `folder` taken out.
    pub fn scan_without_folder(&self, folder: &Path) -> Scan {
        let mut folders = self.record.folders.clone();
        folders.retain(|known| known != folder);
        self.scan_of(folders)
    }

    fn scan_of(&self, folders: Vec<PathBuf>) -> Scan {
        Scan {
            made: self.made,
            folders,
            formats: self.formats.clone(),
            registrations: self.registrations.clone(),
        }
    }

    /// Puts what a scan found in place: its Library Folders become the Library's, and
    /// its Dictionaries replace those found before, keeping their place, enabled state
    /// and index. Returns `false`, changing nothing, if the Library changed while the
    /// scan ran (another scan finished first, a code was entered); scan again then.
    pub fn finish_scan(&mut self, scanned: Scanned) -> Result<bool> {
        if scanned.made != self.made {
            return Ok(false);
        }
        let folders: Vec<PathBuf> = scanned.folders.iter().map(|f| f.path.clone()).collect();
        let found = || scanned.opened.iter().map(|opened| &opened.info.id);
        let known = |record: &Record, id: &String| record.order.contains(id);
        if folders != self.record.folders || found().any(|id| !known(&self.record, id)) {
            // No change of the reader's to take back: they may be about to undo one they
            // made while the scan ran.
            self.record.amend(|record| {
                record.folders.clone_from(&folders);
                // Newcomers join at the end, in the order they were found.
                for id in found() {
                    if !known(record, id) {
                        record.order.push(id.clone());
                    }
                }
            })?;
        }

        self.made.generation += 1;
        let mut before = std::mem::take(&mut self.dictionaries);
        self.dictionaries = scanned
            .opened
            .into_iter()
            .map(|opened| {
                let index = self.known_index(&mut before, &opened.info.id, &opened.stamp);
                let mut info = opened.info;
                if index.is_some() {
                    info.index = IndexState::Ready;
                }
                Dictionary {
                    info,
                    reader: opened.reader,
                    stamp: opened.stamp,
                    index,
                }
            })
            .collect();
        self.folders = scanned.folders;
        self.failures = scanned.failures;
        self.follow_record();
        if self.index_folder.is_none() {
            self.build_indexes();
        }
        Ok(true)
    }

    /// The index a Dictionary already has: the one in memory from before a rescan, or the
    /// stored one, if it was built from the file as it is now. One found damaged since is
    /// neither: it is built again.
    fn known_index(
        &self,
        before: &mut Vec<Dictionary>,
        id: &str,
        stamp: &Stamp,
    ) -> Option<StoredIndex> {
        let same = |d: &Dictionary| d.info.id == id && d.stamp == *stamp && d.index.is_some();
        if let Some(at) = before.iter().position(same) {
            let index = before.swap_remove(at).index;
            return index.filter(|index| !index.is_damaged());
        }
        let folder = self.index_folder.as_ref()?;
        StoredIndex::open(&index_file(folder, id), stamp)
    }

    /// One job for each Dictionary whose index is [`IndexState::Pending`], in Library
    /// order. Run them anywhere (each holds what it needs) and hand each outcome back
    /// with [`Library::finish_index`].
    pub fn index_jobs(&self) -> Vec<IndexJob> {
        self.dictionaries
            .iter()
            .filter(|d| d.info.index == IndexState::Pending)
            .map(|d| IndexJob {
                dictionary_id: d.info.id.clone(),
                title: d.info.title.clone(),
                reader: Arc::clone(&d.reader),
                stamp: d.stamp,
                folder: self.index_folder.clone(),
            })
            .collect()
    }

    /// Puts a built index in place, or records why it could not be built. An outcome
    /// for a Dictionary that has left the Library, or whose file changed meanwhile, is
    /// dropped.
    pub fn finish_index(&mut self, outcome: IndexOutcome) {
        let dictionary = self
            .dictionaries
            .iter_mut()
            .find(|d| d.info.id == outcome.dictionary_id);
        let built = match outcome.result {
            IndexResult::Built(built) => built,
            IndexResult::Cancelled => return,
            IndexResult::Failed(reason) => {
                if let Some(dictionary) = dictionary {
                    dictionary.info.index = IndexState::Failed(reason);
                }
                return;
            }
        };
        let Some(dictionary) = dictionary.filter(|d| d.stamp == built.stamp) else {
            if let Built::File { partial, .. } = &built.place {
                let _ = std::fs::remove_file(partial);
            }
            return;
        };
        let index = match built.place {
            Built::Memory(bytes) => StoredIndex::from_bytes(bytes, &built.stamp)
                .ok_or_else(|| "the index could not be read back".to_owned()),
            Built::File { partial, path } => {
                // Unmap the old index first: a mapped file cannot be replaced on Windows.
                dictionary.index = None;
                std::fs::rename(&partial, &path)
                    .map_err(|error| error.to_string())
                    .and_then(|()| {
                        StoredIndex::open(&path, &built.stamp)
                            .ok_or_else(|| "the stored index could not be read back".to_owned())
                    })
            }
        };
        match index {
            Ok(index) => {
                dictionary.index = Some(index);
                dictionary.info.index = IndexState::Ready;
            }
            Err(reason) => dictionary.info.index = IndexState::Failed(reason),
        }
    }

    /// Builds every pending index here and now, without progress reports. The desktop
    /// shell runs [`Library::index_jobs`] on a thread instead.
    pub fn build_indexes(&mut self) {
        for job in self.index_jobs() {
            let outcome = job.run(&mut |_| ControlFlow::Continue(()));
            self.finish_index(outcome);
        }
    }

    /// Every Dictionary in the Library, enabled or not, in Library order.
    pub fn dictionaries(&self) -> impl Iterator<Item = &DictionaryInfo> {
        self.dictionaries.iter().map(|dictionary| &dictionary.info)
    }

    /// The Dictionary files that were found but could not be opened.
    pub fn failures(&self) -> &[OpenFailure] {
        &self.failures
    }

    /// Unlocks the Dictionary at `path`, which failed to open for want of its registration
    /// code, with the code and e-mail (or device ID) the reader entered. When they unlock
    /// it, they are kept, so the next scan and every later one opens it. When they do not,
    /// nothing is kept and the error says why.
    pub fn register(&mut self, path: &Path, registration: Registration) -> Result<()> {
        let waiting = self.failures.iter().any(|failure| {
            failure.path == path
                && matches!(
                    failure.reason,
                    OpenError::NeedsRegistrationCode | OpenError::WrongRegistrationCode
                )
        });
        let format = self
            .formats
            .iter()
            .find(|format| format.recognises(path))
            .filter(|_| waiting)
            .ok_or_else(|| Error::UnknownDictionary(path.display().to_string()))?;
        match format.open_registered(path, &registration) {
            Ok(reader) => drop(reader),
            Err(OpenError::WrongRegistrationCode) => {
                return Err(Error::WrongRegistration(path.to_owned()));
            }
            Err(OpenError::NeedsRegistrationCode) => {
                return Err(Error::RegistrationCodeNeeded(path.to_owned()));
            }
            Err(reason) => {
                return Err(Error::Dictionary {
                    dictionary: path.display().to_string(),
                    reason: reason.to_string(),
                });
            }
        }
        self.registrations.change(|registrations| {
            registrations.insert(path.to_owned(), registration);
            Ok(())
        })?;
        // A scan already running does not know the code.
        self.made.generation += 1;
        Ok(())
    }

    /// Enables or disables Dictionaries. A disabled Dictionary stays in the Library but
    /// does not answer Lookups.
    pub fn set_enabled(&mut self, ids: &[String], enabled: bool) -> Result<()> {
        self.know(ids)?;
        self.change(|record| {
            record.disabled.retain(|known| !ids.contains(known));
            if !enabled {
                record.disabled.extend_from_slice(ids);
            }
            Ok(())
        })
    }

    /// Moves a Dictionary to just before another one (`None`: to the end), in the order of
    /// `group`, or in Library order when there is none. The other orders stay as they are.
    pub fn place(&mut self, group: Option<&str>, id: &str, before: Option<&str>) -> Result<()> {
        self.change(|record| {
            let order = match group {
                Some(group) => &mut record.group_mut(group)?.dictionaries,
                None => &mut record.order,
            };
            let unknown = |id: &str| Error::UnknownDictionary(id.to_owned());
            let position = |order: &[String], id: &str| order.iter().position(|known| known == id);
            let from = position(order, id).ok_or_else(|| unknown(id))?;
            let moved = order.remove(from);
            let to = match before.filter(|&before| before != id) {
                Some(before) => position(order, before).ok_or_else(|| unknown(before))?,
                None if before.is_some() => from,
                None => order.len(),
            };
            order.insert(to, moved);
            Ok(())
        })
    }

    /// The reader's Groups, in the order they were created, each with its Dictionaries
    /// found in the Library now.
    pub fn groups(&self) -> Vec<Group> {
        let mut groups = self.record.groups.clone();
        for group in &mut groups {
            group.dictionaries.retain(|id| self.find(id).is_some());
        }
        groups
    }

    /// Creates an empty Group named `name` and returns its key. The name must not be
    /// blank or the name of another Group.
    pub fn create_group(&mut self, name: &str) -> Result<String> {
        self.change(|record| {
            let name = record.group_name(name, None)?;
            let next = record
                .groups
                .iter()
                .filter_map(|group| group.id.strip_prefix('g')?.parse::<u64>().ok())
                .max()
                .map_or(1, |last| last + 1);
            let id = format!("g{next}");
            record.groups.push(Group {
                id: id.clone(),
                name,
                dictionaries: Vec::new(),
            });
            Ok(id)
        })
    }

    /// Renames a Group. The name must not be blank or the name of another Group.
    pub fn rename_group(&mut self, id: &str, name: &str) -> Result<()> {
        self.change(|record| {
            record.group_mut(id)?.name = record.group_name(name, Some(id))?;
            Ok(())
        })
    }

    /// Deletes a Group. Its Dictionaries stay in the Library. When it was the Current
    /// Group, Lookups run against the whole Library again.
    pub fn delete_group(&mut self, id: &str) -> Result<()> {
        self.change(|record| {
            record.group_mut(id)?;
            record.groups.retain(|group| group.id != id);
            if record.current_group.as_deref() == Some(id) {
                record.current_group = None;
            }
            Ok(())
        })
    }

    /// Puts Dictionaries into a Group (at the end of its order) or takes them out. Putting
    /// in a member, or taking out a non-member, changes nothing.
    pub fn set_in_group(&mut self, group: &str, ids: &[String], member: bool) -> Result<()> {
        self.know(ids)?;
        self.change(|record| {
            let members = &mut record.group_mut(group)?.dictionaries;
            if member {
                for id in ids {
                    if !members.contains(id) {
                        members.push(id.clone());
                    }
                }
            } else {
                members.retain(|known| !ids.contains(known));
            }
            Ok(())
        })
    }

    /// The key of the Current Group, or `None` when Lookups run against the whole Library.
    pub fn current_group(&self) -> Option<&str> {
        // One the file names but does not hold would leave nothing to answer.
        let current = self.record.current_group.as_deref()?;
        let group = self
            .record
            .groups
            .iter()
            .find(|group| group.id == current)?;
        Some(&group.id)
    }

    /// Makes `group` the Current Group (`None`: the whole Library). Every Lookup after
    /// this runs against it, in its order.
    pub fn set_current_group(&mut self, group: Option<&str>) -> Result<()> {
        self.change(|record| {
            if let Some(id) = group {
                record.group_mut(id)?;
            }
            record.current_group = group.map(str::to_owned);
            Ok(())
        })
    }

    /// Takes the last change to the Groups, the order or the enabled Dictionaries back.
    /// Library Folders are added and removed by scanning, so that is not undone here.
    pub fn undo(&mut self) -> Result<()> {
        self.record.undo()?;
        self.follow_record();
        Ok(())
    }

    /// Another Group that has what the reader typed, for when the Current Group does not:
    /// the first of the other Groups, in the order they were created, whose Dictionaries
    /// file the query, its base form or a headword starting with it; failing those, the
    /// whole Library. `None` when none has it, and for a pattern or an empty query.
    pub fn elsewhere(&self, query: &str) -> Option<Elsewhere> {
        let typed = query.trim();
        let key = index_key(typed);
        if key.is_empty() || Pattern::parse(&key).is_some() {
            return None;
        }
        let current = self.current_group();
        let groups = self.record.groups.iter().map(|group| Some(&*group.id));
        groups
            .chain([None])
            .filter(|&group| group != current)
            .find_map(|group| {
                let headword = self.answering_in(group).offer(typed, &key)?;
                Some(Elsewhere {
                    group: group.map(str::to_owned),
                    headword: headword.to_owned(),
                })
            })
    }

    /// What the enabled Dictionaries in the Current Group say about exactly `headword`, in
    /// Current Group order. Redirects (`@@@LINK=`) are followed; several records under the
    /// headword in one Dictionary are kept together in one Entry.
    pub fn look_up(&self, headword: &str) -> Answers {
        self.answering().look_up(headword)
    }

    /// Up to `limit` suggestions for `query`, from the Current Group: the headwords whose
    /// key starts with the query's, then the headwords that follow them in index order,
    /// like a page of a printed index. A query with wildcards (`*` for any run of
    /// characters, `?` for one) offers only its matches. An empty query browses the index
    /// from its start. Each suggestion counts the Dictionaries in the Current Group that
    /// file it, and a base form is offered only when the Current Group files it.
    pub fn suggest(&self, query: &str, limit: usize) -> Suggestions {
        self.answering().suggest(query, limit)
    }

    /// Up to `limit` more suggestions for `query`, after `headword`: the column continued as
    /// the reader scrolls. A pattern's column continues with its matches; any other column
    /// continues through the index.
    pub fn suggest_after(&self, query: &str, headword: &str, limit: usize) -> Vec<Suggestion> {
        self.answering().suggest_after(query, headword, limit)
    }

    /// The Entry for exactly `headword` in the Dictionary with `dictionary_id`, if that
    /// Dictionary is in the Library, enabled, and has the headword.
    pub fn entry(&self, dictionary_id: &str, headword: &str) -> Result<Option<Entry>> {
        let Some(dictionary) = self.find(dictionary_id).filter(|d| d.info.enabled) else {
            return Ok(None);
        };
        dictionary
            .entry(headword)
            .map_err(|failure| Error::Dictionary {
                dictionary: failure.dictionary_title,
                reason: failure.reason,
            })
    }

    /// The bytes of a file the Dictionary's Entries refer to, by the relative path an Entry
    /// uses (`img/cat.png`): from its MDD files or from beside its main file. `None` when
    /// the Dictionary has no such file; never a file from outside the Dictionary.
    pub fn resource(&self, dictionary_id: &str, path: &str) -> Result<Option<Vec<u8>>> {
        let Some(dictionary) = self.find(dictionary_id).filter(|d| d.info.enabled) else {
            return Ok(None);
        };
        dictionary
            .reader
            .resource(path)
            .map_err(|error| Error::Dictionary {
                dictionary: dictionary.info.title.clone(),
                reason: error.to_string(),
            })
    }

    /// The Dictionaries Lookups run against now: the Current Group's.
    fn answering(&self) -> Answering<'_> {
        self.answering_in(self.current_group())
    }

    /// The enabled Dictionaries of `group` in its order, or of the whole Library in
    /// Library order. A Group that does not exist has none.
    fn answering_in(&self, group: Option<&str>) -> Answering<'_> {
        let mut dictionaries: Vec<&Dictionary> = match group {
            None => self.dictionaries.iter().collect(),
            Some(id) => self
                .record
                .groups
                .iter()
                .filter(|group| group.id == id)
                .flat_map(|group| &group.dictionaries)
                .filter_map(|id| self.find(id))
                .collect(),
        };
        dictionaries.retain(|dictionary| dictionary.info.enabled);
        Answering { dictionaries }
    }

    fn find(&self, id: &str) -> Option<&Dictionary> {
        self.dictionaries.iter().find(|d| d.info.id == id)
    }

    /// Refuses keys no Dictionary in the Library has.
    fn know(&self, ids: &[String]) -> Result<()> {
        match ids.iter().find(|id| self.find(id).is_none()) {
            Some(id) => Err(Error::UnknownDictionary(id.clone())),
            None => Ok(()),
        }
    }

    /// Changes the record, and the Dictionaries with it once that is saved.
    fn change<R>(&mut self, change: impl FnOnce(&mut Record) -> Result<R>) -> Result<R> {
        let result = self.record.change(change)?;
        self.follow_record();
        Ok(result)
    }

    /// Puts the Dictionaries in the order the record says, enabled as it says.
    fn follow_record(&mut self) {
        let record = &self.record;
        for dictionary in &mut self.dictionaries {
            dictionary.info.enabled = !record.disabled.contains(&dictionary.info.id);
        }
        self.dictionaries
            .sort_by_key(|d| record.order.iter().position(|known| *known == d.info.id));
    }
}

impl Record {
    fn group_mut(&mut self, id: &str) -> Result<&mut Group> {
        self.groups
            .iter_mut()
            .find(|group| group.id == id)
            .ok_or_else(|| Error::UnknownGroup(id.to_owned()))
    }

    /// `name` trimmed, if it is not blank and no Group but `renaming` has it.
    fn group_name(&self, name: &str, renaming: Option<&str>) -> Result<String> {
        let name = name.trim();
        let taken = self
            .groups
            .iter()
            .any(|group| group.name == name && Some(&*group.id) != renaming);
        if name.is_empty() || taken {
            return Err(Error::GroupName(name.to_owned()));
        }
        Ok(name.to_owned())
    }
}

fn readable(folder: &Path) -> Result<()> {
    std::fs::read_dir(folder)
        .map(drop)
        .map_err(|source| Error::LibraryFolder {
            folder: folder.to_owned(),
            source,
        })
}
