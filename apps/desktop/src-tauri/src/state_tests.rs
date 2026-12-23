use opendict_core::{OpenError, Theme};
use opendict_mdict_fixture::{Damage, Identity, MdxBuilder};
use serde_json::json;

use super::*;
use crate::ipc::{FailureReason, IndexView};

fn library_folder() -> tempfile::TempDir {
    let folder = tempfile::tempdir().unwrap();
    MdxBuilder::new()
        .title("Sample Dictionary")
        .entry("serendipity", "<p>a happy accident (sample)</p>")
        .write_to(folder.path().join("sample.mdx"))
        .unwrap();
    std::fs::write(folder.path().join("broken.mdx"), b"not a dictionary").unwrap();
    folder
}

const EMAIL: &str = "reader@example.com";
const CODE: &str = "0123456789ABCDEF0123456789ABCDEF";

#[test]
fn a_dictionary_that_needs_a_code_opens_once_the_reader_enters_it() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let bought = folder.path().join("bought.mdx");
    MdxBuilder::new()
        .title("Bought")
        .entry("serendipity", "<p>a happy accident (sample)</p>")
        .registered_to(EMAIL, CODE, Identity::Utf16)
        .write_to(&bought)
        .unwrap();
    let state = AppState::load(data.path(), None);
    let view = serde_json::to_value(&*state.add_folder(folder.path()).unwrap()).unwrap();
    assert_eq!(
        view["failures"],
        json!([{ "path": bought, "reason": { "kind": "needsRegistrationCode" } }])
    );

    let wrong = state.register(&bought, EMAIL, "FEDCBA9876543210FEDCBA9876543210");
    assert_eq!(
        serde_json::to_value(wrong.unwrap_err()).unwrap(),
        json!({ "kind": "wrongCode" })
    );
    let no_code = state.register(&bought, EMAIL, "");
    assert_eq!(
        serde_json::to_value(no_code.unwrap_err()).unwrap(),
        json!({ "kind": "codeNeeded" })
    );

    let view = state.register(&bought, EMAIL, CODE).unwrap();
    index(&state);

    assert_eq!(view.dictionaries[0].title, "Bought");
    assert!(view.failures.is_empty());
    assert_eq!(state.look_up("serendipity").entries.len(), 1);
    let kept = AppState::load(data.path(), None);
    assert_eq!(kept.library().dictionaries.len(), 1, "kept for next time");
}

#[test]
fn a_kept_code_that_no_longer_works_is_its_own_reason() {
    assert_eq!(
        serde_json::to_value(FailureReason::from(&OpenError::WrongRegistrationCode)).unwrap(),
        json!({ "kind": "wrongRegistrationCode" })
    );
}

fn record(state: &AppState, headword: &str) -> Vec<String> {
    let headword = headword.to_owned();
    state
        .change_history(&HistoryChange::Record { headword })
        .unwrap()
        .value
}

/// Changes the Library as the interface asks for it, in JSON.
fn change(state: &AppState, change: serde_json::Value) -> Result<LibraryView, String> {
    let changed = state.change_library(&serde_json::from_value(change).unwrap());
    changed.map(|view| view.value)
}

/// Changes the Word Books as the interface asks for it, in JSON.
fn change_books(state: &AppState, change: serde_json::Value) -> Result<WordBooksView, String> {
    let changed = state.change_word_books(serde_json::from_value(change).unwrap());
    changed.map(|view| view.value)
}

fn save(state: &AppState, headword: &str) -> WordBooksView {
    let save = json!({
        "kind": "save", "headword": headword, "dictionaryId": "0123",
        "dictionaryTitle": "Sample English Dictionary", "newBookName": "Word Book"
    });
    change_books(state, save).unwrap()
}

/// Indexes everything pending and waits until it is done.
fn index(state: &AppState) {
    state.start_indexing(|_| {});
    state.wait_for_indexing();
}

#[test]
fn a_new_library_is_empty() {
    let data = tempfile::tempdir().unwrap();

    let state = AppState::load(data.path(), None);

    assert_eq!(
        serde_json::to_value(&*state.library()).unwrap(),
        json!({
            "folders": [], "dictionaries": [], "failures": [], "indexing": null, "problem": null,
            "groups": [], "currentGroup": null
        })
    );
    assert_eq!(state.look_up("serendipity").entries, []);
}

#[test]
fn an_added_folder_is_shown_and_answers_lookups_once_indexed() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);

    let view = serde_json::to_value(&*state.add_folder(folder.path()).unwrap()).unwrap();

    assert_eq!(
        view["folders"],
        json!([{ "path": folder.path(), "dictionaryCount": 2, "unreadable": [], "problem": null }])
    );
    let dictionary = &view["dictionaries"][0];
    assert_eq!(dictionary["title"], "Sample Dictionary");
    assert_eq!(dictionary["entryCount"], 1);
    assert_eq!(dictionary["enabled"], true);
    assert_eq!(dictionary["index"], json!({ "state": "pending" }));
    assert!(dictionary["size"].as_u64().unwrap() > 0);
    assert_eq!(
        view["failures"],
        json!([{ "path": folder.path().join("broken.mdx"), "reason": { "kind": "notADictionary" } }])
    );

    index(&state);

    let view = serde_json::to_value(&*state.library()).unwrap();
    assert_eq!(
        view["dictionaries"][0]["index"],
        json!({ "state": "ready" })
    );
    assert_eq!(view["indexing"], json!(null));
    let id = view["dictionaries"][0]["id"].as_str().unwrap();
    assert_eq!(
        serde_json::to_value(state.look_up("serendipity").entries).unwrap(),
        json!([{
            "dictionaryId": id,
            "dictionaryTitle": "Sample Dictionary",
            "src": entry_protocol::entry_url(id, "serendipity"),
            "allowNetwork": false,
            "sound": null,
            "pronunciation": null,
            "asAuthored": false
        }])
    );
}

#[test]
fn indexing_reports_each_dictionary_and_ends_with_nothing_in_progress() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));

    let record = Arc::clone(&seen);
    state.start_indexing(move |view| record.lock().unwrap().push(view.value.indexing));
    state.wait_for_indexing();

    let seen = seen.lock().unwrap();
    let first = seen[0]
        .as_ref()
        .expect("the first report names the Dictionary");
    assert_eq!(first.title, "Sample Dictionary");
    assert_eq!((first.done, first.total, first.waiting), (0, 1, 0));
    assert_eq!(seen.last(), Some(&None));
}

#[test]
fn cancelled_indexing_leaves_dictionaries_pending_until_started_again() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();

    // The reader cancels as soon as the first progress report arrives.
    let canceller = state.clone();
    state.start_indexing(move |view| {
        if view.indexing.is_some() {
            canceller.cancel_indexing();
        }
    });
    state.wait_for_indexing();

    assert_eq!(state.library().dictionaries[0].index, IndexView::Pending);
    assert_eq!(state.library().indexing, None);
    assert_eq!(state.look_up("serendipity").entries, []);

    index(&state);

    assert_eq!(state.library().dictionaries[0].index, IndexView::Ready);
    assert_eq!(state.look_up("serendipity").entries.len(), 1);
}

#[test]
fn a_patterns_column_continues_with_its_matches_only() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();
    index(&state);

    assert_eq!(state.suggest_after("a*", "apple", 50), []);
    assert_eq!(
        serde_json::to_value(state.suggest_after("s*", "s", 50)).unwrap(),
        json!([{ "headword": "serendipity", "count": 1 }])
    );
}

#[test]
fn a_dictionary_that_fails_to_index_is_shown_with_its_reason() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    std::fs::write(
        folder.path().join("damaged.mdx"),
        MdxBuilder::new()
            .title("Damaged")
            .entry("apple", "<p>a fruit (sample)</p>")
            .build_damaged(Damage::KeyBlock),
    )
    .unwrap();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();

    index(&state);

    let view = serde_json::to_value(&*state.library()).unwrap();
    let states: Vec<_> = view["dictionaries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| (d["title"].clone(), d["index"]["state"].clone()))
        .collect();
    assert_eq!(
        states,
        [
            (json!("Damaged"), json!("failed")),
            (json!("Sample Dictionary"), json!("ready")),
        ]
    );
    assert_eq!(state.look_up("serendipity").entries.len(), 1);
}

/// MDict, except that opening `slow.mdx` waits until [`SLOW_GATE`] opens: a Library
/// Folder that takes as long to scan as a test needs.
struct SlowFormat;

/// (whether `slow.mdx` is being opened, whether it may finish)
static SLOW_GATE: (Mutex<(bool, bool)>, std::sync::Condvar) =
    (Mutex::new((false, false)), std::sync::Condvar::new());

impl opendict_core::DictionaryFormat for SlowFormat {
    fn recognises(&self, path: &Path) -> bool {
        opendict_core::MdictFormat.recognises(path)
    }

    fn open(&self, path: &Path) -> Result<Box<dyn opendict_core::DictionaryReader>, OpenError> {
        if path.file_name().is_some_and(|name| name == "slow.mdx") {
            let (lock, changed) = &SLOW_GATE;
            let mut gate = lock.lock().unwrap();
            gate.0 = true;
            changed.notify_all();
            while !gate.1 {
                gate = changed.wait(gate).unwrap();
            }
        }
        opendict_core::MdictFormat.open(path)
    }
}

#[test]
fn lookups_are_answered_while_a_library_folder_is_being_scanned() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load_with(data.path(), None, &[&SlowFormat]);
    state.add_folder(folder.path()).unwrap();
    index(&state);
    let slow = tempfile::tempdir().unwrap();
    MdxBuilder::new()
        .title("Slow")
        .entry("serendipity", "<p>found late (sample)</p>")
        .write_to(slow.path().join("slow.mdx"))
        .unwrap();

    let adding = {
        let state = state.clone();
        let slow = slow.path().to_owned();
        std::thread::spawn(move || state.add_folder(&slow))
    };
    let (lock, changed) = &SLOW_GATE;
    let gate = lock.lock().unwrap();
    let (gate, _) = changed
        .wait_timeout_while(gate, Duration::from_secs(10), |gate| !gate.0)
        .unwrap();
    assert!(gate.0, "the scan reached the slow Dictionary");
    drop(gate);
    let (answer, answered) = std::sync::mpsc::channel();
    {
        let state = state.clone();
        std::thread::spawn(move || answer.send(state.look_up("serendipity").entries));
    }
    let during = answered.recv_timeout(Duration::from_secs(5));
    lock.lock().unwrap().1 = true;
    changed.notify_all();
    let added = adding.join().unwrap().unwrap();

    assert_eq!(during.expect("answered during the scan").len(), 1);
    assert_eq!(added.dictionaries.len(), 2);
    index(&state);
    assert_eq!(state.look_up("serendipity").entries.len(), 2);
}

/// MDict on a disk that wakes up only when the test lets it.
struct SleepingFormat;

static AWAKE: std::sync::Barrier = std::sync::Barrier::new(2);

impl opendict_core::DictionaryFormat for SleepingFormat {
    fn recognises(&self, path: &Path) -> bool {
        opendict_core::MdictFormat.recognises(path)
    }

    fn open(&self, path: &Path) -> Result<Box<dyn opendict_core::DictionaryReader>, OpenError> {
        AWAKE.wait();
        opendict_core::MdictFormat.open(path)
    }
}

#[test]
fn a_slow_disk_holds_up_the_library_alone() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    std::fs::remove_file(folder.path().join("broken.mdx")).unwrap();
    let only = Some(folder.path().to_owned());
    let state = AppState::load_with(data.path(), only, &[&SleepingFormat]);

    assert_eq!(*state.history().unwrap(), [""; 0]);
    assert_eq!(state.data_directory().problem, None);
    let asked = {
        let state = state.clone();
        std::thread::spawn(move || state.library())
    };
    std::thread::sleep(Duration::from_millis(50));
    assert!(
        !asked.is_finished(),
        "the Library is asked for before it is open"
    );
    AWAKE.wait();
    assert_eq!(asked.join().unwrap().dictionaries.len(), 1);
}

/// MDict, counting the records read from `counted.mdx` in [`RECORDS_READ`].
struct CountingFormat;

static RECORDS_READ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

struct CountingReader(Box<dyn opendict_core::DictionaryReader>);

impl opendict_core::DictionaryReader for CountingReader {
    fn title(&self) -> &str {
        self.0.title()
    }

    fn entry_count(&self) -> usize {
        self.0.entry_count()
    }

    fn headwords(
        &self,
        progress: &mut dyn FnMut(usize) -> ControlFlow<()>,
    ) -> Result<Option<Vec<(String, opendict_core::Location)>>, opendict_core::FormatError> {
        self.0.headwords(progress)
    }

    fn record(
        &self,
        location: opendict_core::Location,
    ) -> Result<opendict_core::RawRecord, opendict_core::FormatError> {
        RECORDS_READ.fetch_add(1, Ordering::SeqCst);
        self.0.record(location)
    }
}

impl opendict_core::DictionaryFormat for CountingFormat {
    fn recognises(&self, path: &Path) -> bool {
        opendict_core::MdictFormat.recognises(path)
    }

    fn open(&self, path: &Path) -> Result<Box<dyn opendict_core::DictionaryReader>, OpenError> {
        let reader = opendict_core::MdictFormat.open(path)?;
        Ok(match path.file_name().is_some_and(|n| n == "counted.mdx") {
            true => Box::new(CountingReader(reader)),
            false => reader,
        })
    }
}

#[test]
fn an_entry_just_looked_up_reaches_its_frame_without_being_read_again() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    MdxBuilder::new()
        .title("Counted")
        .entry(
            "serendipity",
            r#"<p>a happy accident <a href="sound://s.mp3">listen</a> (sample)</p>"#,
        )
        .write_to(folder.path().join("counted.mdx"))
        .unwrap();
    let state = AppState::load_with(data.path(), None, &[&CountingFormat]);
    state.add_folder(folder.path()).unwrap();
    index(&state);
    let before = RECORDS_READ.load(Ordering::SeqCst);

    let entries = state.look_up("serendipity").entries;
    let html = state
        .entry_html(&entries[0].dictionary_id, "serendipity")
        .unwrap()
        .unwrap();

    assert_eq!(entries[0].sound.as_deref(), Some("s.mp3"));
    assert!(html.contains("a happy accident"));
    assert_eq!(RECORDS_READ.load(Ordering::SeqCst) - before, 1);
    // Another headword is read from the Dictionary as before.
    assert_eq!(
        state
            .entry_html(&entries[0].dictionary_id, "no such word")
            .unwrap(),
        None
    );
}

#[test]
fn a_disabled_dictionary_no_longer_answers() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    let id = state.add_folder(folder.path()).unwrap().dictionaries[0]
        .id
        .clone();
    index(&state);

    let view = state
        .change_library(&LibraryChange::Enable {
            ids: vec![id],
            enabled: false,
        })
        .unwrap();

    assert!(!view.dictionaries[0].enabled);
    assert_eq!(state.look_up("serendipity").entries, []);
}

#[test]
fn the_environment_override_is_a_library_of_that_folder_alone() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();

    let state = AppState::load(data.path(), Some(folder.path().to_owned()));
    state.rescan().unwrap();

    assert_eq!(state.look_up("serendipity").entries.len(), 1);
    assert!(
        !data.path().join("library.json").exists(),
        "the reader's Library file is not touched"
    );
    assert!(
        !data.path().join("indexes").exists(),
        "nor is anything stored beside it"
    );
}

#[test]
fn committed_lookups_are_kept_in_history_in_the_data_directory() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);

    record(&state, "apple");
    let history = record(&state, "serendipity");

    assert_eq!(history, ["serendipity", "apple"]);
    let restarted = AppState::load(data.path(), None);
    assert_eq!(*restarted.history().unwrap(), ["serendipity", "apple"]);
    assert!(data.path().join("history.json").exists());
}

#[test]
fn history_can_be_cleared_and_brought_back() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);
    record(&state, "apple");

    assert_eq!(
        *state.change_history(&HistoryChange::Clear).unwrap(),
        [""; 0]
    );
    let back = state.change_history(&HistoryChange::Undo).unwrap();
    assert_eq!(*back, ["apple"]);
    let forget = HistoryChange::Forget {
        headword: "apple".to_owned(),
    };
    state.change_history(&forget).unwrap();

    assert!(state.history().unwrap().is_empty());
}

#[test]
fn suggestions_reach_the_interface_in_the_lookup_result_shape() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();
    index(&state);

    assert_eq!(
        serde_json::to_value(state.suggest("ser", 50)).unwrap(),
        json!({
            "items": [{ "headword": "serendipity", "count": 1 }],
            "lemma": null,
            "near": false,
            "miss": false,
            "browse": false
        })
    );
    assert_eq!(
        serde_json::to_value(state.suggest("serendipities", 50)).unwrap()["lemma"],
        json!({ "from": "serendipities", "to": "serendipity" })
    );
    assert_eq!(
        serde_json::to_value(state.suggest_after("", "apple", 50)).unwrap(),
        json!([{ "headword": "serendipity", "count": 1 }])
    );
}

#[test]
fn without_a_library_there_is_nothing_to_suggest() {
    let data = tempfile::tempdir().unwrap();

    let state = AppState::load(data.path(), None);

    let suggestions = state.suggest("", 50);
    assert!(suggestions.browse && suggestions.items.is_empty());
    assert_eq!(state.suggest_after("", "a", 50), []);
}

#[test]
fn each_entry_says_how_the_headword_is_said_where_it_shows_that() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    MdxBuilder::new()
        .title("A Sample Learner's")
        .entry(
            "serif",
            r#"<span class="phon">/ˈserɪf/</span> a small line (sample)"#,
        )
        .write_to(folder.path().join("a-learner.mdx"))
        .unwrap();
    MdxBuilder::new()
        .title("B Sample Thesaurus")
        .entry("serif", "<p>see also: sans serif (sample)</p>")
        .write_to(folder.path().join("b-thesaurus.mdx"))
        .unwrap();
    let state = AppState::load(data.path(), Some(folder.path().to_owned()));

    let said: Vec<Option<String>> = state
        .look_up("serif")
        .entries
        .into_iter()
        .map(|entry| entry.pronunciation)
        .collect();

    assert_eq!(said, [Some("/ˈserɪf/".to_owned()), None]);
}

/// A Library of two indexed Dictionaries, "A Sample" (apple) and "B Sample" (apple,
/// banana), and their keys.
fn two_dictionaries(data: &Path, folder: &Path) -> (AppState, String, String) {
    for (file, title, words) in [
        ("a.mdx", "A Sample", &["apple"][..]),
        ("b.mdx", "B Sample", &["apple", "banana"][..]),
    ] {
        words
            .iter()
            .fold(MdxBuilder::new().title(title), |builder, word| {
                builder.entry(word, "<p>a word (sample)</p>")
            })
            .write_to(folder.join(file))
            .unwrap();
    }
    let state = AppState::load(data, None);
    let view = state.add_folder(folder).unwrap();
    index(&state);
    let (a, b) = (
        view.dictionaries[0].id.clone(),
        view.dictionaries[1].id.clone(),
    );
    (state, a, b)
}

/// A reader's data: an indexed Library, a Lookup in History, a saved word and a theme.
fn filled(home: &Path, folder: &Path) -> AppState {
    let state = AppState::load(home, None);
    state.add_folder(folder).unwrap();
    index(&state);
    record(&state, "serendipity");
    save(&state, "serendipity");
    let dark = AppearanceChange::Theme(Theme::Dark);
    state.change_appearance(dark).unwrap();
    state
}

/// What the reader sees of their data through `state`.
fn seen(state: &AppState) -> (usize, Vec<String>, usize, Theme) {
    (
        state.look_up("serendipity").entries.len(),
        state.history().unwrap().value,
        state.word_books().unwrap().books[0].words.len(),
        state.appearance().theme,
    )
}

fn reader_data() -> (usize, Vec<String>, usize, Theme) {
    (1, vec!["serendipity".to_owned()], 1, Theme::Dark)
}

#[test]
fn the_data_directory_moves_with_everything_in_it_and_is_used_from_then_on() {
    let home = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let synced = tempfile::tempdir().unwrap();
    let to = synced.path().join("OpenDict");
    let state = filled(home.path(), folder.path());
    assert_eq!(
        serde_json::to_value(state.data_directory()).unwrap(),
        json!({ "path": home.path(), "isDefault": true, "problem": null })
    );

    let view = state.move_data_directory(&to).unwrap();

    assert_eq!(
        serde_json::to_value(view).unwrap(),
        json!({ "path": to, "isDefault": false, "problem": null })
    );
    assert_eq!(seen(&state), reader_data());
    assert!(!home.path().join("library.json").exists());
    assert!(!home.path().join("history.json").exists());
    let restarted = AppState::load(home.path(), None);
    assert_eq!(restarted.data_directory().path, to);
    assert_eq!(seen(&restarted), reader_data());
    assert_eq!(
        restarted.library().dictionaries[0].index,
        IndexView::Ready,
        "the indexes moved too"
    );
}

#[test]
fn the_data_moves_while_a_dictionary_is_being_indexed() {
    let home = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let synced = tempfile::tempdir().unwrap();
    let state = AppState::load(home.path(), None);
    state.add_folder(folder.path()).unwrap();
    state.start_indexing(|_| {});

    state.move_data_directory(synced.path()).unwrap();
    index(&state);

    assert_eq!(state.look_up("serendipity").entries.len(), 1);
    let restarted = AppState::load(home.path(), None);
    assert_eq!(restarted.data_directory().path, synced.path());
    assert_eq!(restarted.look_up("serendipity").entries.len(), 1);
}

#[test]
fn a_folder_holding_other_data_is_offered_for_use_instead() {
    let folder = library_folder();
    let synced = tempfile::tempdir().unwrap();
    let other_home = tempfile::tempdir().unwrap();
    let other = filled(other_home.path(), folder.path());
    other.move_data_directory(synced.path()).unwrap();
    let home = tempfile::tempdir().unwrap();
    let state = AppState::load(home.path(), None);
    record(&state, "own");

    let refused = state.move_data_directory(synced.path()).unwrap_err();

    assert_eq!(
        serde_json::to_value(refused).unwrap(),
        json!({ "kind": "holdsData", "detail": synced.path() })
    );
    assert_eq!(*state.history().unwrap(), ["own"]);
    let view = state.use_data_directory(synced.path()).unwrap();
    assert_eq!(view.path, synced.path());
    assert_eq!(seen(&state), reader_data());
    assert_eq!(seen(&AppState::load(home.path(), None)), reader_data());
}

#[test]
fn a_data_directory_that_has_gone_is_reported_and_another_can_be_chosen() {
    let home = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let synced = tempfile::tempdir().unwrap();
    let to = synced.path().join("OpenDict");
    filled(home.path(), folder.path())
        .move_data_directory(&to)
        .unwrap();
    std::fs::rename(&to, synced.path().join("Unplugged")).unwrap();

    let state = AppState::load(home.path(), None);

    let view = state.data_directory();
    assert_eq!(view.path, to);
    assert!(view.problem.is_some());
    assert!(state.library().problem.is_some());
    assert!(state.history().is_err());
    assert!(
        state
            .change_history(&HistoryChange::Record {
                headword: "lost".to_owned()
            })
            .is_err(),
        "nothing is written elsewhere"
    );
    let view = state
        .use_data_directory(&synced.path().join("Unplugged"))
        .unwrap();
    assert_eq!(view.problem, None);
    assert_eq!(seen(&state), reader_data());
}

#[test]
fn a_move_that_fails_keeps_the_data_in_use_where_it_was() {
    let home = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = filled(home.path(), folder.path());

    let error = state
        .move_data_directory(&home.path().join("indexes").join("inside"))
        .unwrap_err();

    assert!(matches!(error, DataDirectoryError::Failed(_)), "{error:?}");
    assert_eq!(state.data_directory().path, home.path());
    assert_eq!(seen(&state), reader_data());
}

#[test]
fn a_saved_word_is_kept_in_the_data_directory_with_where_it_came_from() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);

    let books = save(&state, "serendipity");

    let book = &books.books[0];
    assert_eq!(books.current, Some(book.id));
    assert_eq!(book.name, "Word Book", "the first word makes a Word Book");
    let word = serde_json::to_value(&book.words[0]).unwrap();
    assert_eq!(word["headword"], "serendipity");
    assert_eq!(word["dictionaryId"], "0123");
    assert_eq!(word["dictionaryTitle"], "Sample English Dictionary");
    assert_eq!(word["note"], json!(null));
    assert!(
        word["added"].as_u64().unwrap() > 1_700_000_000_000,
        "milliseconds since 1970"
    );
    let restarted = AppState::load(data.path(), None);
    assert_eq!(restarted.word_books().unwrap().value, books);
    assert_eq!(save(&state, "serendipity"), books, "it is there already");
}

#[test]
fn word_books_are_managed_and_exported_as_the_interface_asks() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);
    let ask = |change| change_books(&state, change).unwrap();
    let first = ask(json!({ "kind": "create", "name": "Novel" })).current;
    let second = ask(json!({ "kind": "create", "name": "Paper" })).current;
    ask(json!({ "kind": "choose", "id": first }));
    save(&state, "banter");
    save(&state, "apple");
    ask(json!({ "kind": "setNote", "id": first, "headword": "banter", "note": "at breakfast" }));
    ask(json!({ "kind": "remove", "id": first, "headword": "apple" }));
    ask(json!({ "kind": "rename", "id": first, "name": "Middlemarch" }));
    assert_eq!(ask(json!({ "kind": "delete", "id": first })).books.len(), 1);
    ask(json!({ "kind": "undo" }));
    let books = ask(json!({ "kind": "delete", "id": second }));

    assert_eq!(books.books.len(), 1);
    assert_eq!(books.books[0].name, "Middlemarch");
    let note = books.books[0].words[0].note.as_deref();
    assert_eq!(note, Some("at breakfast"));
    let file = data.path().join("Middlemarch.tsv");
    state
        .export_word_book(first.unwrap(), &file, ExportFormat::Tsv)
        .unwrap();
    let text = std::fs::read_to_string(&file).unwrap();
    let expected = "\u{feff}Headword\tNote\tDictionary\tAdded\nbanter\tat breakfast\tSample English Dictionary\t";
    assert!(text.starts_with(expected), "{text}");
}

#[test]
fn damaged_files_are_set_aside_and_said_and_everything_goes_on() {
    let data = tempfile::tempdir().unwrap();
    for name in ["library", "preferences", "history", "word-books"] {
        std::fs::write(data.path().join(format!("{name}.json")), "{ broken").unwrap();
    }
    let folder = library_folder();

    let state = AppState::load(data.path(), None);

    let mut names: Vec<String> = state
        .set_aside()
        .iter()
        .map(|file| file.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "history.damaged.json",
            "library.damaged.json",
            "preferences.damaged.json",
            "word-books.damaged.json"
        ]
    );
    state.add_folder(folder.path()).unwrap();
    index(&state);
    assert_eq!(state.look_up("serendipity").entries.len(), 1);
    assert_eq!(record(&state, "serendipity"), ["serendipity"]);
    assert_eq!(save(&state, "serendipity").books.len(), 1);
    assert!(AppState::load(data.path(), None).set_aside().is_empty());
}

#[test]
fn a_dictionary_that_cannot_be_read_is_named_beside_the_entries_of_the_others() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    std::fs::write(
        folder.path().join("broken.mdx"),
        MdxBuilder::new()
            .title("Broken")
            .entry("serendipity", "<p>lost (sample)</p>")
            .build_damaged(Damage::RecordBlock),
    )
    .unwrap();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();
    index(&state);

    let answers = serde_json::to_value(state.look_up("serendipity")).unwrap();

    assert_eq!(answers["entries"].as_array().unwrap().len(), 1);
    assert_eq!(answers["failures"][0]["dictionaryTitle"], "Broken");
    let reason = answers["failures"][0]["reason"].as_str().unwrap();
    assert!(reason.contains("damaged"), "{reason}");
}

#[test]
fn groups_and_the_current_group_reach_the_interface_with_the_library() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let (state, a, b) = two_dictionaries(data.path(), folder.path());
    let ask = |asked| change(&state, asked).unwrap();

    let view = ask(json!({ "kind": "createGroup", "name": "Reading" }));
    let group = view.groups[0].id.clone();
    ask(json!({ "kind": "setInGroup", "group": group, "ids": [b, a], "member": true }));
    ask(json!({ "kind": "place", "group": group, "id": a, "before": b }));
    ask(json!({ "kind": "renameGroup", "id": group, "name": "Close reading" }));
    let view = ask(json!({ "kind": "setCurrentGroup", "group": group }));

    let view = serde_json::to_value(view).unwrap();
    assert_eq!(
        view["groups"],
        json!([{ "id": group, "name": "Close reading", "dictionaries": [a, b] }])
    );
    assert_eq!(view["currentGroup"], json!(group));
    let entries = state.look_up("apple").entries;
    let titles: Vec<&str> = entries.iter().map(|e| &*e.dictionary_title).collect();
    assert_eq!(titles, ["A Sample", "B Sample"]);

    ask(json!({ "kind": "setInGroup", "group": group, "ids": [b], "member": false }));
    assert_eq!(state.look_up("banana").entries, []);
    assert_eq!(
        serde_json::to_value(state.elsewhere("banana")).unwrap(),
        json!({ "group": null, "headword": "banana" })
    );

    let view = ask(json!({ "kind": "deleteGroup", "id": group }));
    assert!(view.groups.is_empty() && view.current_group.is_none());
    assert_eq!(state.look_up("banana").entries.len(), 1);
    assert_eq!(state.elsewhere("banana"), None);
    let view = ask(json!({ "kind": "undo" }));
    assert_eq!(view.current_group, Some(group));
    ask(json!({ "kind": "enable", "ids": [a, b], "enabled": false }));
    assert_eq!(state.look_up("apple").entries, []);
}

#[test]
fn a_group_needs_a_name_of_its_own() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);
    let create = |name: &str| change(&state, json!({ "kind": "createGroup", "name": name }));
    create("Reading").unwrap();

    assert!(create(" Reading ").is_err());
    assert!(create("").is_err());
}

#[test]
fn how_the_page_reads_is_kept_in_the_data_directory() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);
    assert_eq!(
        serde_json::to_value(*state.appearance()).unwrap(),
        json!({ "theme": "system", "allAsAuthored": false, "textSize": 16, "zoom": 100 })
    );

    let mut changed = *state.appearance();
    for change in [
        json!({ "theme": "dark" }),
        json!({ "allAsAuthored": true }),
        json!({ "textSize": 99 }),
        json!({ "zoom": 150 }),
        json!({ "language": null }),
        json!({ "language": "zh-CN" }),
    ] {
        let change = serde_json::from_value(change).unwrap();
        changed = *state.change_appearance(change).unwrap();
    }

    let kept = *AppState::load(data.path(), None).appearance();
    assert_eq!(kept, changed);
    assert_eq!(
        serde_json::to_value(kept).unwrap(),
        json!({
            "theme": "dark", "allAsAuthored": true, "textSize": 32, "zoom": 150, "language": "zh-CN"
        })
    );
}

/// The interface can ask again before a cancelled run has noticed that it was.
#[test]
fn indexing_started_right_after_a_cancel_goes_on() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();

    let again = state.clone();
    let once = std::sync::Once::new();
    state.start_indexing(move |view| {
        if view.indexing.is_some() {
            once.call_once(|| {
                again.cancel_indexing();
                again.start_indexing(|_| {});
            });
        }
    });
    state.wait_for_indexing();

    assert_eq!(state.library().dictionaries[0].index, IndexView::Ready);
}

/// The interface may ask for indexing at any moment. One that started in the middle of a
/// move would write an index into a folder that is being copied or removed.
#[test]
fn indexing_does_not_start_while_the_data_directory_moves() {
    let data = tempfile::tempdir().unwrap();
    let folder = library_folder();
    let state = AppState::load(data.path(), None);
    state.add_folder(folder.path()).unwrap();
    let started = Arc::new(AtomicBool::new(false));

    let (asker, heard) = (state.clone(), Arc::clone(&started));
    let moved = state.reload_data(move |_| {
        asker.start_indexing(move |_| heard.store(true, Ordering::SeqCst));
        Ok(())
    });
    assert!(moved.is_ok());
    state.wait_for_indexing();
    assert!(!started.load(Ordering::SeqCst));
    assert_eq!(state.library().dictionaries[0].index, IndexView::Pending);

    index(&state);
    assert_eq!(state.library().dictionaries[0].index, IndexView::Ready);
}

/// Answers and events reach a window in any order; the revision says which is the later.
/// (That it is given out while the store is still locked, [`Store`] sees to.)
#[test]
fn of_two_answers_the_later_has_the_higher_revision() {
    let data = tempfile::tempdir().unwrap();
    let state = AppState::load(data.path(), None);
    let record = HistoryChange::Record {
        headword: "apple".to_owned(),
    };
    let before = state.history().unwrap();
    let changed = state.change_history(&record).unwrap();
    let after = state.history().unwrap();
    assert!(before.revision < changed.revision && changed.revision < after.revision);
    assert_eq!(changed.value, after.value);
}
