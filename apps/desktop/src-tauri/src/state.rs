//! What the shell holds between commands, whichever window or thread asks.

use std::collections::VecDeque;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime};

use opendict_core::{
    Appearance, AppearanceChange, DataDirectory, DictionaryFormat, Error as CoreError,
    ExportFormat, History, Library, MdictFormat, Preferences, Registration, SavedFrom, Scan,
    WordBookId, WordBooks,
};

use crate::entry_protocol;
use crate::ipc::{
    AnswerFailureView, AnswersView, DataDirectoryError, DataDirectoryView, ElsewhereView,
    EntryView, HistoryChange, IndexingView, LibraryChange, LibraryView, RegisterError, Stamped,
    SuggestionView, SuggestionsView, WordBooksChange, WordBooksView,
};

/// One of the things the reader keeps, or why it could not be read. Any number may read
/// it at once.
///
/// When several are locked together it is in the order [`Inner`] lists them.
struct Store<T>(RwLock<Result<T, String>>);

impl<T> Store<T> {
    fn new(value: Result<T, String>) -> Store<T> {
        Store(RwLock::new(value))
    }

    // A panic while holding a lock leaves the value as it was; it is kept in use.
    fn lock(&self) -> RwLockReadGuard<'_, Result<T, String>> {
        self.0.read().unwrap_or_else(PoisonError::into_inner)
    }

    fn lock_mut(&self) -> RwLockWriteGuard<'_, Result<T, String>> {
        self.0.write().unwrap_or_else(PoisonError::into_inner)
    }

    /// What `read` makes of the value.
    fn read<R>(&self, read: impl FnOnce(&T) -> R) -> Result<R, String> {
        self.lock().as_ref().map(read).map_err(String::clone)
    }

    /// The value as `view` shows it.
    fn view<V>(&self, view: impl FnOnce(&T) -> V) -> Result<Stamped<V>, String> {
        self.read(|value| Stamped::now(view(value)))
    }

    /// Makes `change`, then returns the value as it is afterwards, as `view` shows it.
    fn change<V>(
        &self,
        change: impl FnOnce(&mut T) -> opendict_core::Result<()>,
        view: impl FnOnce(&T) -> V,
    ) -> Result<Stamped<V>, String> {
        let mut guard = self.lock_mut();
        let value = guard.as_mut().map_err(|problem| problem.clone())?;
        change(value).map_err(|error| error.to_string())?;
        Ok(Stamped::now(view(value)))
    }
}

/// The data directory, or where it should be and why it cannot be used.
type Located = Result<DataDirectory, DataDirectoryView>;

/// The reader's data and the indexing that runs beside it. Cloning shares the same state.
#[derive(Clone)]
pub struct AppState {
    inner: Arc<Inner>,
}

struct Inner {
    /// The app's home folder, which says where the data directory is.
    home: PathBuf,
    /// The one Library Folder used instead of the reader's Library, if any.
    override_folder: Option<PathBuf>,
    /// The dictionary formats the Library reads.
    formats: Vec<&'static dyn DictionaryFormat>,
    /// The data directory, or where it should be and why it cannot be used.
    data: Mutex<Located>,
    library: Store<Library>,
    preferences: Store<Preferences>,
    history: Store<History>,
    word_books: Store<WordBooks>,
    /// The Entries of the last few Lookups, as the Entry scheme serves them, so their
    /// frames do not read them from the Dictionary again. Filled only while `library` is
    /// locked and emptied whenever it is changed, so it never holds what is no longer so.
    rendered: Mutex<Rendered>,
    /// What is being indexed right now, for the Library view.
    indexing: Mutex<Option<IndexingView>>,
    /// Whether an indexing thread is running. Changed only while `library` is locked for a
    /// change, so a thread that finds no work cannot miss a Dictionary added meanwhile.
    indexing_running: AtomicBool,
    cancel: AtomicBool,
    /// Locked before `library` when both are, but after `data`. (While `held` is set,
    /// whoever locks it lets go again without locking anything else, so the one who set it
    /// may take it with the rest locked.)
    worker: Mutex<Worker>,
}

/// The thread that indexes.
#[derive(Default)]
struct Worker {
    /// The latest one, which may have ended.
    thread: Option<JoinHandle<()>>,
    /// The data directory is being moved: none may start, or it would write an index into
    /// a folder that is being copied or removed.
    held: bool,
}

/// The Entries of the latest Lookups, newest last, by the headword looked up.
#[derive(Default)]
struct Rendered {
    lookups: VecDeque<(String, Vec<opendict_core::Entry>)>,
}

impl Rendered {
    /// How many Lookups' Entries are kept: the main window's and the Mini Window's latest,
    /// with room for a preview or two between a Lookup and its frames loading.
    const LOOKUPS: usize = 4;

    fn keep(&mut self, headword: &str, entries: Vec<opendict_core::Entry>) {
        self.lookups.retain(|(kept, _)| kept != headword);
        if self.lookups.len() == Self::LOOKUPS {
            self.lookups.pop_front();
        }
        self.lookups.push_back((headword.to_owned(), entries));
    }

    fn html(&self, dictionary_id: &str, headword: &str) -> Option<String> {
        let (_, entries) = self.lookups.iter().find(|(kept, _)| kept == headword)?;
        entries
            .iter()
            .find(|entry| entry.dictionary_id == dictionary_id)
            .map(|entry| entry.html.clone())
    }
}

/// How often indexing progress is passed on while a Dictionary is being indexed.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl AppState {
    /// Loads the reader's data from the data directory that `home` (the app's folder
    /// for its data) says, which starts as `home` itself. With `override_folder` (from
    /// the environment, for tests and development) the Library is that one folder
    /// instead, kept only in memory, so the reader's own Library is never touched.
    pub fn load(home: &Path, override_folder: Option<PathBuf>) -> AppState {
        Self::load_with(home, override_folder, &[&MdictFormat])
    }

    /// Like [`AppState::load`], reading only the given formats.
    ///
    /// The Library is opened on a thread of its own: its files may be on a disk that is
    /// slow or asleep, and the window does not wait for them. Whatever needs the Library
    /// does, at its lock.
    pub fn load_with(
        home: &Path,
        override_folder: Option<PathBuf>,
        formats: &[&'static dyn DictionaryFormat],
    ) -> AppState {
        let data = located(home);
        let library_file = kept(&data, |d| Ok(d.library_file()));
        let inner = Arc::new(Inner {
            home: home.to_owned(),
            formats: formats.to_vec(),
            // What is said if opening it panics.
            library: Store::new(Err("the Library could not be opened".to_owned())),
            preferences: Store::new(kept(&data, |d| Preferences::load(&d.preferences_file()))),
            history: Store::new(kept(&data, |d| History::load(&d.history_file()))),
            word_books: Store::new(kept(&data, |d| WordBooks::load(&d.word_books_file()))),
            override_folder,
            data: Mutex::new(data),
            rendered: Mutex::default(),
            indexing: Mutex::default(),
            indexing_running: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            worker: Mutex::default(),
        });
        let (locked, is_locked) = std::sync::mpsc::channel();
        let opening = Arc::clone(&inner);
        std::thread::spawn(move || {
            let mut library = opening.library.lock_mut();
            let _ = locked.send(());
            *library = opening.open_library(library_file);
        });
        // From here on nobody can see the Library before it has been opened.
        let _ = is_locked.recv();
        AppState { inner }
    }

    /// Where the reader's data is kept.
    pub fn data_directory(&self) -> DataDirectoryView {
        data_view(&lock(&self.inner.data))
    }

    /// Files of the reader's found damaged as they were loaded, by the names they were
    /// given when they were set aside.
    pub fn set_aside(&self) -> Vec<PathBuf> {
        let inner = &*self.inner;
        let library = inner
            .library
            .read(|library| library.set_aside().map(Path::to_owned).collect::<Vec<_>>());
        let others = [
            inner
                .preferences
                .read(|p| p.set_aside().map(Path::to_owned)),
            inner.history.read(|h| h.set_aside().map(Path::to_owned)),
            inner.word_books.read(|w| w.set_aside().map(Path::to_owned)),
        ];
        let mut files = library.unwrap_or_default();
        files.extend(others.into_iter().flatten().flatten());
        files
    }

    /// Moves the reader's data into the folder `to` and uses it from then on. Indexing
    /// stops for the move; start it again afterwards. On failure the data stays, and
    /// is used, where it was.
    pub fn move_data_directory(&self, to: &Path) -> Result<DataDirectoryView, DataDirectoryError> {
        self.reload_data(|data| {
            let data = data.as_mut().map_err(|view| {
                DataDirectoryError::Failed(view.problem.clone().unwrap_or_default())
            })?;
            data.relocate(to, &mut |_| ControlFlow::Continue(()))
                .map(drop)
                .map_err(|error| match error {
                    CoreError::DataDirectoryHoldsData(path) => DataDirectoryError::HoldsData(path),
                    other => DataDirectoryError::Failed(other.to_string()),
                })
        })
    }

    /// Uses the data already in `folder` (starting afresh if there is none) from then
    /// on; the data used until now stays where it is. Indexing stops for the switch;
    /// start it again afterwards.
    pub fn use_data_directory(
        &self,
        folder: &Path,
    ) -> Result<DataDirectoryView, DataDirectoryError> {
        self.reload_data(|data| {
            *data = Ok(DataDirectory::use_folder(&self.inner.home, folder)
                .map_err(|error| DataDirectoryError::Failed(error.to_string()))?);
            Ok(())
        })
    }

    /// Lets go of every file in the data directory, applies `change` to it, and loads
    /// the reader's data again from wherever it is afterwards.
    fn reload_data(
        &self,
        change: impl FnOnce(&mut Located) -> Result<(), DataDirectoryError>,
    ) -> Result<DataDirectoryView, DataDirectoryError> {
        let inner = &*self.inner;
        let mut data = lock(&inner.data);
        lock(&inner.worker).held = true;
        self.cancel_indexing();
        self.wait_for_indexing();
        let mut library = inner.library.lock_mut();
        let mut preferences = inner.preferences.lock_mut();
        let mut history = inner.history.lock_mut();
        let mut word_books = inner.word_books.lock_mut();
        // The index files are let go first: the Library maps them, and they could then be
        // neither copied safely nor removed.
        *library = Err("the data directory is moving".to_owned());
        lock(&inner.rendered).lookups.clear();

        let changed = change(&mut data);

        *library = inner.open_library(kept(&data, |d| Ok(d.library_file())));
        *preferences = kept(&data, |d| Preferences::load(&d.preferences_file()));
        *history = kept(&data, |d| History::load(&d.history_file()));
        *word_books = kept(&data, |d| WordBooks::load(&d.word_books_file()));
        // Whoever starts indexing next still waits for the Library.
        lock(&inner.worker).held = false;
        changed.map(|()| data_view(&data))
    }

    /// The Entries for exactly `headword`, from enabled, indexed Dictionaries of the
    /// Current Group. Without a Library there are none.
    pub fn look_up(&self, headword: &str) -> AnswersView {
        let guard = self.inner.library.lock();
        let Ok(library) = &*guard else {
            return AnswersView::default();
        };
        let answers = library.look_up(headword);
        let entries = answers.entries.iter().map(|entry| EntryView {
            src: entry_protocol::entry_url(&entry.dictionary_id, headword),
            allow_network: self.allows_network(&entry.dictionary_id),
            as_authored: self.as_authored(&entry.dictionary_id),
            sound: entry.sound(),
            pronunciation: opendict_core::pronunciation(headword, &entry.html),
            dictionary_id: entry.dictionary_id.clone(),
            dictionary_title: entry.dictionary_title.clone(),
        });
        let failures = answers.failures.iter().map(|failure| AnswerFailureView {
            dictionary_title: failure.dictionary_title.clone(),
            reason: failure.reason.clone(),
        });
        let view = AnswersView {
            entries: entries.collect(),
            failures: failures.collect(),
        };
        lock(&self.inner.rendered).keep(headword, answers.entries);
        view
    }

    /// Up to `limit` suggestions for `query`. Without a Library there are none.
    pub fn suggest(&self, query: &str, limit: usize) -> SuggestionsView {
        let browse = query.trim().is_empty();
        let suggestions = self.inner.library.read(|l| l.suggest(query, limit).into());
        suggestions.unwrap_or(SuggestionsView {
            items: Vec::new(),
            lemma: None,
            near: false,
            miss: !browse,
            browse,
        })
    }

    /// Up to `limit` more suggestions for `query` after `headword`: the headword column,
    /// continued.
    pub fn suggest_after(&self, query: &str, headword: &str, limit: usize) -> Vec<SuggestionView> {
        let more = self
            .inner
            .library
            .read(|library| library.suggest_after(query, headword, limit));
        more.unwrap_or_default()
            .into_iter()
            .map(Into::into)
            .collect()
    }

    /// Another Group that has `query` when the Current Group does not. Without a Library
    /// there is none.
    pub fn elsewhere(&self, query: &str) -> Option<ElsewhereView> {
        let found = self.inner.library.read(|library| library.elsewhere(query));
        found.ok().flatten().map(|found| ElsewhereView {
            group: found.group,
            headword: found.headword,
        })
    }

    /// The HTML of one Dictionary's Entry for exactly `headword`.
    pub fn entry_html(
        &self,
        dictionary_id: &str,
        headword: &str,
    ) -> Result<Option<String>, String> {
        if let Some(html) = lock(&self.inner.rendered).html(dictionary_id, headword) {
            return Ok(Some(html));
        }
        let entry = self
            .inner
            .library
            .read(|library| library.entry(dictionary_id, headword));
        match entry {
            Ok(entry) => entry
                .map(|entry| entry.map(|entry| entry.html))
                .map_err(|error| error.to_string()),
            Err(_) => Ok(None),
        }
    }

    /// A file one Dictionary's Entries refer to.
    pub fn resource(&self, dictionary_id: &str, path: &str) -> Result<Option<Vec<u8>>, String> {
        let resource = self
            .inner
            .library
            .read(|library| library.resource(dictionary_id, path));
        match resource {
            Ok(resource) => resource.map_err(|error| error.to_string()),
            Err(_) => Ok(None),
        }
    }

    /// Whether the reader allowed the Dictionary network access. If the preferences
    /// cannot be read, no Dictionary has it.
    pub fn allows_network(&self, dictionary_id: &str) -> bool {
        let allows = self
            .inner
            .preferences
            .read(|preferences| preferences.allows_network(dictionary_id));
        allows.unwrap_or(false)
    }

    pub fn set_allow_network(&self, dictionary_id: &str, allow: bool) -> Result<(), String> {
        let preferences = &self.inner.preferences;
        preferences.change(|p| p.set_allows_network(dictionary_id, allow), |_| ())?;
        Ok(())
    }

    /// Whether, in the dark theme, the Dictionary shows as authored. If the preferences
    /// cannot be read, every Dictionary is recoloured.
    fn as_authored(&self, dictionary_id: &str) -> bool {
        let as_authored = self
            .inner
            .preferences
            .read(|preferences| preferences.as_authored(dictionary_id));
        as_authored.unwrap_or(false)
    }

    pub fn set_as_authored(&self, dictionary_id: &str, as_authored: bool) -> Result<(), String> {
        let preferences = &self.inner.preferences;
        preferences.change(|p| p.set_as_authored(dictionary_id, as_authored), |_| ())?;
        Ok(())
    }

    /// How the page reads. If the preferences cannot be read, the defaults.
    pub fn appearance(&self) -> Stamped<Appearance> {
        let appearance = self.inner.preferences.view(Preferences::appearance);
        appearance.unwrap_or_else(|_| Stamped::now(Appearance::default()))
    }

    /// Returns the appearance as it is afterwards, its sizes within readable limits.
    pub fn change_appearance(
        &self,
        change: AppearanceChange,
    ) -> Result<Stamped<Appearance>, String> {
        self.inner.preferences.change(
            |preferences| preferences.change_appearance(change),
            Preferences::appearance,
        )
    }

    /// The headwords of committed Lookups, newest first.
    pub fn history(&self) -> Result<Stamped<Vec<String>>, String> {
        self.inner.history.view(|h| h.headwords().to_vec())
    }

    /// Returns History as it is afterwards.
    pub fn change_history(&self, change: &HistoryChange) -> Result<Stamped<Vec<String>>, String> {
        let apply = |history: &mut History| match change {
            HistoryChange::Record { headword } => history.record(headword),
            HistoryChange::Forget { headword } => history.forget(headword),
            HistoryChange::Clear => history.clear(),
            HistoryChange::Undo => history.undo(),
        };
        self.inner.history.change(apply, |h| h.headwords().to_vec())
    }

    pub fn word_books(&self) -> Result<Stamped<WordBooksView>, String> {
        self.inner.word_books.view(|books| books.into())
    }

    /// Returns the Word Books as they are afterwards.
    pub fn change_word_books(
        &self,
        change: WordBooksChange,
    ) -> Result<Stamped<WordBooksView>, String> {
        let apply = |books: &mut WordBooks| match change {
            WordBooksChange::Save {
                headword,
                dictionary_id,
                dictionary_title,
                new_book_name,
            } => {
                let saved_from = SavedFrom {
                    dictionary_id,
                    dictionary_title,
                };
                books.save(&headword, saved_from, &new_book_name, SystemTime::now())
            }
            WordBooksChange::Create { name } => books.create(&name).map(drop),
            WordBooksChange::Rename { id, name } => books.rename(WordBookId(id), &name),
            WordBooksChange::Delete { id } => books.delete(WordBookId(id)),
            WordBooksChange::Choose { id } => books.choose(WordBookId(id)),
            WordBooksChange::Remove { id, headword } => books.remove(WordBookId(id), &headword),
            WordBooksChange::SetNote { id, headword, note } => {
                books.set_note(WordBookId(id), &headword, &note)
            }
            WordBooksChange::Undo => books.undo(),
        };
        self.inner.word_books.change(apply, |books| books.into())
    }

    /// Writes the Word Book to `file`.
    pub fn export_word_book(
        &self,
        id: u64,
        file: &Path,
        format: ExportFormat,
    ) -> Result<(), String> {
        let exported = self
            .inner
            .word_books
            .read(|books| books.export(WordBookId(id), file, format));
        exported?.map_err(|error| error.to_string())
    }

    /// The Word Book's name, to suggest a name for the file it is exported to.
    pub fn word_book_name(&self, id: u64) -> Option<String> {
        let name = |books: &WordBooks| books.book(WordBookId(id)).map(|book| book.name.clone());
        self.inner.word_books.read(name).ok().flatten()
    }

    pub fn library(&self) -> Stamped<LibraryView> {
        self.view(&self.inner.library.lock())
    }

    fn view(&self, library: &Result<Library, String>) -> Stamped<LibraryView> {
        Stamped::now(match library {
            Ok(library) => LibraryView::of(library, lock(&self.inner.indexing).clone()),
            Err(problem) => LibraryView {
                problem: Some(problem.clone()),
                ..LibraryView::default()
            },
        })
    }

    /// Applies `change` to the Library and returns what `read` makes of it afterwards.
    fn change<R, E>(
        &self,
        change: impl FnOnce(&mut Library) -> Result<R, E>,
        no_library: impl FnOnce(String) -> E,
    ) -> Result<(R, Stamped<LibraryView>), E> {
        let mut guard = self.inner.library.lock_mut();
        let library = match guard.as_mut() {
            Ok(library) => library,
            Err(problem) => return Err(no_library(problem.clone())),
        };
        lock(&self.inner.rendered).lookups.clear();
        let result = change(library)?;
        Ok((result, self.view(&guard)))
    }

    /// Returns the Library as it is afterwards.
    pub fn change_library(&self, change: &LibraryChange) -> Result<Stamped<LibraryView>, String> {
        let apply = |library: &mut Library| match change {
            LibraryChange::Enable { ids, enabled } => library.set_enabled(ids, *enabled),
            LibraryChange::Place { group, id, before } => {
                library.place(group.as_deref(), id, before.as_deref())
            }
            LibraryChange::CreateGroup { name } => library.create_group(name).map(drop),
            LibraryChange::RenameGroup { id, name } => library.rename_group(id, name),
            LibraryChange::DeleteGroup { id } => library.delete_group(id),
            LibraryChange::SetInGroup { group, ids, member } => {
                library.set_in_group(group, ids, *member)
            }
            LibraryChange::SetCurrentGroup { group } => library.set_current_group(group.as_deref()),
            LibraryChange::Undo => library.undo(),
        };
        self.change(|library| apply(library).map_err(|e| e.to_string()), |e| e)
            .map(|((), view)| view)
    }

    pub fn add_folder(&self, folder: &Path) -> Result<Stamped<LibraryView>, String> {
        self.scan(|library| library.scan_with_folder(folder))
    }

    pub fn remove_folder(&self, folder: &Path) -> Result<Stamped<LibraryView>, String> {
        self.scan(|library| Ok(Some(library.scan_without_folder(folder))))
    }

    pub fn rescan(&self) -> Result<Stamped<LibraryView>, String> {
        self.scan(|library| Ok(Some(library.scan())))
    }

    /// Runs the scan `plan` makes (none: nothing to do) without holding the Library, so
    /// Lookups are answered meanwhile, then puts its result in place; plans and runs it
    /// again if the Library changed while it ran.
    fn scan(
        &self,
        plan: impl Fn(&Library) -> opendict_core::Result<Option<Scan>>,
    ) -> Result<Stamped<LibraryView>, String> {
        loop {
            let planned = self.inner.library.read(&plan)?;
            let Some(scan) = planned.map_err(|error| error.to_string())? else {
                return Ok(self.library());
            };
            let scanned = scan.run();
            let finish =
                |library: &mut Library| library.finish_scan(scanned).map_err(|e| e.to_string());
            let (finished, view) = self.change(finish, |problem| problem)?;
            if finished {
                return Ok(view);
            }
        }
    }

    /// Unlocks the Dictionary at `path` with the registration code and e-mail the reader
    /// entered (the code may be empty when the Dictionary carries its own). They are kept
    /// only when they work. Neither is ever logged or put into an error message.
    pub fn register(
        &self,
        path: &Path,
        email: &str,
        code: &str,
    ) -> Result<Stamped<LibraryView>, RegisterError> {
        let registration = Registration {
            email: email.trim().to_owned(),
            code: code.trim().to_owned(),
        };
        let unlock = |library: &mut Library| {
            library
                .register(path, registration)
                .map_err(|error| match error {
                    CoreError::WrongRegistration(_) => RegisterError::WrongCode,
                    CoreError::RegistrationCodeNeeded(_) => RegisterError::CodeNeeded,
                    other => RegisterError::Failed(other.to_string()),
                })
        };
        self.change(unlock, RegisterError::Failed)?;
        self.rescan().map_err(RegisterError::Failed)
    }

    /// Indexes every Dictionary that needs it, one at a time on a background thread, so
    /// Lookups go on meanwhile. `notify` receives the Library view whenever indexing
    /// progresses or a Dictionary's index is done. Does nothing new if indexing is
    /// already running (that run picks up Dictionaries added since), nor while the data
    /// directory is being moved.
    pub fn start_indexing(&self, notify: impl Fn(Stamped<LibraryView>) + Send + 'static) {
        let mut worker = lock(&self.inner.worker);
        if worker.held {
            return;
        }
        {
            let _library = self.inner.library.lock_mut();
            self.inner.cancel.store(false, Ordering::SeqCst);
            if self.inner.indexing_running.swap(true, Ordering::SeqCst) {
                return;
            }
        }
        let state = self.clone();
        // A previous run has already ended: it cleared `indexing_running`.
        worker.thread = Some(std::thread::spawn(move || state.index(&notify)));
    }

    /// Stops indexing. The Dictionary being read and those still waiting stay pending
    /// until indexing is started again.
    pub fn cancel_indexing(&self) {
        self.inner.cancel.store(true, Ordering::SeqCst);
    }

    /// Waits until the indexing run started last has ended.
    pub fn wait_for_indexing(&self) {
        let thread = lock(&self.inner.worker).thread.take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }

    /// The indexing thread: takes the first pending Dictionary, indexes it without
    /// holding the Library, puts the index in place, and repeats until none is left or
    /// the reader cancels.
    fn index(&self, notify: &dyn Fn(Stamped<LibraryView>)) {
        let cancelled = || self.inner.cancel.load(Ordering::SeqCst);
        loop {
            let (job, waiting) = {
                let guard = self.inner.library.lock_mut();
                let mut jobs = match &*guard {
                    Ok(library) if !cancelled() => library.index_jobs(),
                    _ => Vec::new(),
                }
                .into_iter();
                let Some(job) = jobs.next() else {
                    self.inner.indexing_running.store(false, Ordering::SeqCst);
                    *lock(&self.inner.indexing) = None;
                    drop(guard);
                    notify(self.library());
                    return;
                };
                (job, jobs.len())
            };

            let mut progress = IndexingView {
                dictionary_id: job.dictionary_id().to_owned(),
                title: job.title().to_owned(),
                done: 0,
                total: job.entry_count(),
                waiting,
            };
            let report = |progress: &IndexingView| {
                *lock(&self.inner.indexing) = Some(progress.clone());
                notify(self.library());
            };
            report(&progress);
            let mut reported = Instant::now();
            let outcome = job.run(&mut |done| {
                if cancelled() {
                    return ControlFlow::Break(());
                }
                progress.done = done;
                if reported.elapsed() >= PROGRESS_INTERVAL {
                    reported = Instant::now();
                    report(&progress);
                }
                ControlFlow::Continue(())
            });

            if let Ok(library) = self.inner.library.lock_mut().as_mut() {
                library.finish_index(outcome);
            }
        }
    }
}

/// The data directory `home` says, or where it should be and why it cannot be used.
fn located(home: &Path) -> Located {
    DataDirectory::locate(home).map_err(|error| DataDirectoryView {
        path: match &error {
            CoreError::DataDirectoryMissing(path) => path.clone(),
            _ => home.to_owned(),
        },
        is_default: false,
        problem: Some(error.to_string()),
    })
}

fn data_view(data: &Located) -> DataDirectoryView {
    match data {
        Ok(data) => DataDirectoryView {
            path: data.path().to_owned(),
            is_default: data.is_default(),
            problem: None,
        },
        Err(view) => view.clone(),
    }
}

impl Inner {
    fn open_library(&self, file: Result<PathBuf, String>) -> Result<Library, String> {
        let file = file?;
        match &self.override_folder {
            Some(folder) => Library::open_with(folder, &self.formats),
            None => Library::load_with(&file, &self.formats),
        }
        .map_err(|error| error.to_string())
    }
}

/// What `load` reads from the data directory, or why there is none.
fn kept<T>(
    data: &Located,
    load: impl FnOnce(&DataDirectory) -> opendict_core::Result<T>,
) -> Result<T, String> {
    match data {
        Ok(data) => load(data).map_err(|error| error.to_string()),
        Err(view) => Err(view.problem.clone().unwrap_or_default()),
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
