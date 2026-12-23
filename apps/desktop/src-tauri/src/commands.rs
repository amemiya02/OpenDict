//! Tauri commands. Each one only forwards to [`AppState`] or the Mini Window; no Library or
//! Lookup logic lives here. Commands that may wait for the Library or the disk run off the
//! main thread (`async`), so the window stays responsive meanwhile.

use std::path::PathBuf;

use opendict_core::{Appearance, AppearanceChange, ExportFormat, Theme};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::ipc::{
    AnswersView, DataDirectoryError, DataDirectoryView, ElsewhereView, HistoryChange,
    LibraryChange, LibraryView, RegisterError, Stamped, SuggestionView, SuggestionsView,
    WordBooksChange, WordBooksView,
};
use crate::mini::settings::Role;
use crate::mini::{self, Mini, MiniSettingsView, Summons};
use crate::state::AppState;
use crate::{EXPORT_DIR_ENV, PICK_FOLDER_ENV};

/// The events that tell a window that another one changed what the reader keeps (or, for
/// the Library, how far indexing is). Each carries what the command that made the change
/// returned to its own window. (Adding a Library Folder and scanning start indexing, which
/// tells every window.)
pub const LIBRARY_EVENT: &str = "library";
pub const APPEARANCE_EVENT: &str = "appearance";
pub const HISTORY_EVENT: &str = "history";
pub const WORD_BOOKS_EVENT: &str = "word-books";
/// Tells every window that the reader's data is read from another place now, so whatever
/// it shows of it is to be asked for again.
pub const DATA_EVENT: &str = "data-replaced";
/// Tells the other windows that a Dictionary's Entries are shown another way now, or may no
/// longer use the network: one that has them on its page reads them again.
pub const ENTRIES_EVENT: &str = "entries-changed";

fn tell_the_others(window: &WebviewWindow, event: &str, news: impl Serialize + Clone) {
    let _ = window.emit_filter(event, news, |target| match target {
        EventTarget::WebviewWindow { label } => label != window.label(),
        _ => false,
    });
}

#[tauri::command(async)]
pub fn look_up(state: State<'_, AppState>, headword: String) -> AnswersView {
    state.look_up(&headword)
}

#[tauri::command(async)]
pub fn suggest(state: State<'_, AppState>, query: String, limit: usize) -> SuggestionsView {
    state.suggest(&query, limit)
}

#[tauri::command(async)]
pub fn suggest_after(
    state: State<'_, AppState>,
    query: String,
    headword: String,
    limit: usize,
) -> Vec<SuggestionView> {
    state.suggest_after(&query, &headword, limit)
}

/// Another Group that has `query` when the Current Group does not, for the no-match page.
#[tauri::command(async)]
pub fn elsewhere(state: State<'_, AppState>, query: String) -> Option<ElsewhereView> {
    state.elsewhere(&query)
}

#[tauri::command(async)]
pub fn library(state: State<'_, AppState>) -> Stamped<LibraryView> {
    state.library()
}

#[tauri::command(async)]
pub fn change_library(
    window: WebviewWindow,
    state: State<'_, AppState>,
    change: LibraryChange,
) -> Result<Stamped<LibraryView>, String> {
    let view = state.change_library(&change)?;
    tell_the_others(&window, LIBRARY_EVENT, &view);
    Ok(view)
}

/// Asks the reader for a folder with the system dialog. Returns `None` when the reader
/// cancels. The dialog runs on the Rust side, so the interface needs no file-system or
/// dialog permissions of its own. With `OPENDICT_PICK_FOLDER` set (tests), that is the
/// folder, without asking.
#[tauri::command]
pub async fn choose_folder(app: AppHandle) -> Result<Option<PathBuf>, String> {
    if let Some(folder) = std::env::var_os(PICK_FOLDER_ENV) {
        return Ok(Some(folder.into()));
    }
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|folder| folder.into_path().map_err(|error| error.to_string()))
        .transpose()
}

#[tauri::command(async)]
pub fn add_library_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: PathBuf,
) -> Result<Stamped<LibraryView>, String> {
    let view = state.add_folder(&path)?;
    start_indexing(&app, &state);
    Ok(view)
}

#[tauri::command(async)]
pub fn remove_library_folder(
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: PathBuf,
) -> Result<Stamped<LibraryView>, String> {
    let view = state.remove_folder(&path)?;
    tell_the_others(&window, LIBRARY_EVENT, &view);
    Ok(view)
}

#[tauri::command(async)]
pub fn rescan_library(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Stamped<LibraryView>, String> {
    let view = state.rescan()?;
    start_indexing(&app, &state);
    Ok(view)
}

/// Unlocks a Dictionary that needs a registration code with the code and e-mail the
/// reader entered; they are kept locally when they work. The unlocked Dictionary is
/// indexed in the background.
#[tauri::command(async)]
pub fn register_dictionary(
    app: AppHandle,
    state: State<'_, AppState>,
    path: PathBuf,
    email: String,
    code: String,
) -> Result<Stamped<LibraryView>, RegisterError> {
    let view = state.register(&path, &email, &code)?;
    start_indexing(&app, &state);
    Ok(view)
}

/// Indexes the Dictionaries still waiting for their index (after a cancel, say).
#[tauri::command(async)]
pub fn index_library(app: AppHandle, state: State<'_, AppState>) {
    start_indexing(&app, &state);
}

/// Stops indexing; the Dictionaries not yet indexed wait until it is started again.
#[tauri::command]
pub fn cancel_indexing(state: State<'_, AppState>) {
    state.cancel_indexing();
}

/// Starts indexing in the background, passing each change of the Library view on to
/// the interface as a [`LIBRARY_EVENT`].
pub fn start_indexing(app: &AppHandle, state: &AppState) {
    let app = app.clone();
    state.start_indexing(move |view| {
        let _ = app.emit(LIBRARY_EVENT, view);
    });
}

/// The headwords of committed Lookups, newest first.
#[tauri::command(async)]
pub fn history(state: State<'_, AppState>) -> Result<Stamped<Vec<String>>, String> {
    state.history()
}

#[tauri::command(async)]
pub fn change_history(
    window: WebviewWindow,
    state: State<'_, AppState>,
    change: HistoryChange,
) -> Result<Stamped<Vec<String>>, String> {
    let history = state.change_history(&change)?;
    tell_the_others(&window, HISTORY_EVENT, &history);
    Ok(history)
}

#[tauri::command(async)]
pub fn word_books(state: State<'_, AppState>) -> Result<Stamped<WordBooksView>, String> {
    state.word_books()
}

#[tauri::command(async)]
pub fn change_word_books(
    window: WebviewWindow,
    state: State<'_, AppState>,
    change: WordBooksChange,
) -> Result<Stamped<WordBooksView>, String> {
    let books = state.change_word_books(change)?;
    tell_the_others(&window, WORD_BOOKS_EVENT, &books);
    Ok(books)
}

/// Asks the reader where to save the Word Book with the system dialog, then exports it
/// there. Returns the file, or `None` when the reader cancels. With `OPENDICT_EXPORT_DIR`
/// set (tests), the file goes into that folder without asking.
#[tauri::command]
pub async fn export_word_book(
    app: AppHandle,
    state: State<'_, AppState>,
    id: u64,
    format: ExportFormat,
) -> Result<Option<PathBuf>, String> {
    let name = state
        .word_book_name(id)
        .ok_or_else(|| format!("there is no Word Book {id}"))?;
    let (kind, extension) = match format {
        ExportFormat::Csv => ("CSV", "csv"),
        ExportFormat::Tsv => ("TSV", "tsv"),
    };
    let file_name = format!("{}.{extension}", file_name(&name));
    let file = match std::env::var_os(EXPORT_DIR_ENV) {
        Some(folder) => PathBuf::from(folder).join(file_name),
        None => {
            let asked = app
                .dialog()
                .file()
                .set_file_name(&file_name)
                .add_filter(kind, &[extension])
                .blocking_save_file();
            let Some(file) = asked else {
                return Ok(None);
            };
            file.into_path().map_err(|error| error.to_string())?
        }
    };
    state.export_word_book(id, &file, format)?;
    Ok(Some(file))
}

/// The Word Book's name with the characters file systems refuse replaced.
fn file_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let safe = safe.trim().trim_end_matches('.');
    if safe.is_empty() {
        "Word Book".to_owned()
    } else {
        safe.to_owned()
    }
}

#[tauri::command(async)]
pub fn appearance(state: State<'_, AppState>) -> Stamped<Appearance> {
    state.appearance()
}

/// Remembers a change to how the page reads and gives the windows the part that is theirs;
/// returns all of it as it is now.
#[tauri::command(async)]
pub fn change_appearance(
    window: WebviewWindow,
    state: State<'_, AppState>,
    change: AppearanceChange,
) -> Result<Stamped<Appearance>, String> {
    let appearance = state.change_appearance(change)?;
    match change {
        AppearanceChange::Theme(_) => apply_theme(window.app_handle(), appearance.theme),
        AppearanceChange::Zoom(_) => apply_zoom(window.app_handle(), appearance.zoom),
        AppearanceChange::AllAsAuthored(_) => tell_the_others(&window, ENTRIES_EVENT, ()),
        _ => {}
    }
    tell_the_others(&window, APPEARANCE_EVENT, &appearance);
    Ok(appearance)
}

/// Gives the windows the reader's theme; `System` lets them follow the operating system.
/// Each window takes it itself, so its native frame and material (Mica) match the page and
/// its webview's `prefers-color-scheme` follows.
pub fn apply_theme(app: &AppHandle, theme: Theme) {
    let theme = match theme {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    };
    app.set_theme(theme);
    for window in app.webview_windows().values() {
        let _ = window.set_theme(theme);
    }
}

/// Zooms every window's page, Entry frames included, to `percent`.
pub fn apply_zoom(app: &AppHandle, percent: u32) {
    for window in app.webview_windows().values() {
        // A platform without page zoom keeps the page at its own size.
        let _ = window.set_zoom(f64::from(percent) / 100.0);
    }
}

#[tauri::command(async)]
pub fn set_allow_network(
    window: WebviewWindow,
    state: State<'_, AppState>,
    dictionary_id: String,
    allow: bool,
) -> Result<(), String> {
    state.set_allow_network(&dictionary_id, allow)?;
    tell_the_others(&window, ENTRIES_EVENT, ());
    Ok(())
}

#[tauri::command(async)]
pub fn set_as_authored(
    window: WebviewWindow,
    state: State<'_, AppState>,
    dictionary_id: String,
    as_authored: bool,
) -> Result<(), String> {
    state.set_as_authored(&dictionary_id, as_authored)?;
    tell_the_others(&window, ENTRIES_EVENT, ());
    Ok(())
}

/// Files of the reader's found damaged at the start, by the names they were given when
/// they were set aside: said once, so nothing goes missing in silence.
#[tauri::command(async)]
pub fn set_aside(state: State<'_, AppState>, mini: State<'_, Mini>) -> Vec<PathBuf> {
    let mut files = state.set_aside();
    files.extend(mini.set_aside());
    files
}

/// Where the reader's data is kept.
#[tauri::command(async)]
pub fn data_directory(state: State<'_, AppState>) -> DataDirectoryView {
    state.data_directory()
}

/// Moves the reader's data into `path` and uses it from then on.
#[tauri::command(async)]
pub fn move_data_directory(
    app: AppHandle,
    state: State<'_, AppState>,
    path: PathBuf,
) -> Result<DataDirectoryView, DataDirectoryError> {
    let moved = mini::through(&app, || state.move_data_directory(&path));
    after_reload(&app, &state, &moved);
    moved
}

/// Uses the data already in `path` from then on, leaving the data used until now where
/// it is.
#[tauri::command(async)]
pub fn use_data_directory(
    app: AppHandle,
    state: State<'_, AppState>,
    path: PathBuf,
) -> Result<DataDirectoryView, DataDirectoryError> {
    let used = mini::through(&app, || state.use_data_directory(&path));
    after_reload(&app, &state, &used);
    used
}

/// Starts the indexing that was stopped for the data directory again, and follows the data
/// if it is somewhere else now.
fn after_reload(
    app: &AppHandle,
    state: &AppState,
    data: &Result<DataDirectoryView, DataDirectoryError>,
) {
    start_indexing(app, state);
    if data.is_err() {
        return;
    }
    let appearance = state.appearance();
    apply_theme(app, appearance.theme);
    apply_zoom(app, appearance.zoom);
    let _ = app.emit(DATA_EVENT, ());
}

/// The latest summons of the Mini Window, for a Mini Window that loaded after it.
#[tauri::command]
pub fn mini_summons(mini: State<'_, Mini>) -> Option<Summons> {
    mini.last()
}

/// Esc in the Mini Window: it goes, and focus goes back to where the reader was.
#[tauri::command]
pub fn close_mini(app: AppHandle) {
    mini::close(&app);
}

/// "Open in main window" from the Mini Window.
#[tauri::command]
pub fn open_in_main(app: AppHandle, headword: String) {
    mini::open_in_main(&app, &headword);
}

/// Ends OpenDict, the Mini Window and its shortcuts included.
#[tauri::command]
pub fn quit(app: AppHandle) {
    mini::quit(&app);
}

#[tauri::command(async)]
pub fn mini_settings(mini: State<'_, Mini>) -> MiniSettingsView {
    mini.view()
}

/// Changes one of the global shortcuts; `None` turns it off. Async: registering waits for
/// the main thread.
#[tauri::command(async)]
pub fn set_shortcut(
    app: AppHandle,
    role: Role,
    accelerator: Option<String>,
) -> Result<MiniSettingsView, String> {
    mini::set_shortcut(&app, role, accelerator.as_deref())
}

#[tauri::command(async)]
pub fn set_watch_clipboard(app: AppHandle, on: bool) -> Result<MiniSettingsView, String> {
    mini::set_watch_clipboard(&app, on)
}
