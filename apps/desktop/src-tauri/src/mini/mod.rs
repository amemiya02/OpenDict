//! The Mini Window: a second, frameless, always-on-top window summoned by a global
//! shortcut over whatever application the reader is in. The shortcut copies the
//! selection there (putting the clipboard back afterwards), opens the Mini Window beside
//! the pointer and looks the selection up; Esc closes it and gives focus back. A second
//! shortcut brings the main window forward, and clipboard watching (off by default)
//! looks up whatever the reader copies.

pub mod placement;
pub mod selection;
pub mod settings;

#[cfg(target_os = "windows")]
mod uia;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod unix;
#[cfg(target_os = "windows")]
mod windows;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{App, AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::ipc::DataDirectoryView;
use crate::window::MAIN;
use placement::Area;
use settings::{MiniSettings, Role, SettingsView};

/// The Mini Window's label in `tauri.conf.json` (declared with `"create": false`; built here).
pub const MINI: &str = "mini";

/// Sent to the Mini Window with a [`Summons`] each time it is summoned.
pub const SUMMONED_EVENT: &str = "mini-summoned";
/// Sent to the main window with a headword when the reader opens it there.
pub const OPEN_EVENT: &str = "open-in-main";

/// What the Mini Window is to look up. `serial` tells summonses apart, so the same text
/// summoned twice is looked up twice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summons {
    pub text: String,
    pub serial: u64,
}

/// The settings as the interface shows them, and which shortcuts could not be
/// registered (another application has them).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniSettingsView {
    #[serde(flatten)]
    pub settings: SettingsView,
    pub unavailable: Vec<&'static str>,
    /// Why the settings file could not be read, if it could not.
    pub problem: Option<String>,
}

/// The Mini Window's state, managed by the app.
pub struct Mini {
    kept: Mutex<Kept>,
    /// Held while the settings change and the system follows, one change after another.
    /// Not `kept` itself: registering a shortcut waits for the main thread, which reads it.
    changing: Mutex<()>,
    last: Mutex<Option<Summons>>,
    serial: AtomicU64,
    /// Where the reader was when the Mini Window was summoned.
    focus: Mutex<Option<Focus>>,
    /// A capture is under way: its copy and restore are not the reader's copies.
    capturing: AtomicBool,
    /// The clipboard's change count after the last capture put it back.
    restored: AtomicU64,
}

struct Kept {
    settings: MiniSettings,
    /// Shortcuts the system refused (another application registered them first).
    unavailable: Vec<Role>,
}

impl Kept {
    /// The shortcut for `role` that brings OpenDict up when pressed, if one does.
    fn working(&self, role: Role) -> Option<Shortcut> {
        let shortcut = self.settings.shortcut(role);
        shortcut.filter(|_| !self.unavailable.contains(&role))
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Mini {
    pub fn load(data: &DataDirectoryView) -> Mini {
        Mini {
            kept: Mutex::new(Kept {
                settings: MiniSettings::load(settings_file(data)),
                unavailable: Vec::new(),
            }),
            changing: Mutex::new(()),
            last: Mutex::new(None),
            serial: AtomicU64::new(0),
            focus: Mutex::new(None),
            capturing: AtomicBool::new(false),
            restored: AtomicU64::new(0),
        }
    }

    pub fn view(&self) -> MiniSettingsView {
        let kept = lock(&self.kept);
        MiniSettingsView {
            settings: kept.settings.view(),
            unavailable: kept
                .unavailable
                .iter()
                .map(|role| role_name(*role))
                .collect(),
            problem: kept.settings.problem().map(str::to_owned),
        }
    }

    /// Where the settings file went when it was found damaged.
    pub fn set_aside(&self) -> Option<PathBuf> {
        lock(&self.kept).settings.set_aside().map(Path::to_owned)
    }

    /// Whether the reader can bring OpenDict up while its main window is closed.
    fn within_reach(&self) -> bool {
        let kept = lock(&self.kept);
        kept.settings.watch_clipboard() || ROLES.iter().any(|role| kept.working(*role).is_some())
    }

    /// The latest summons, for a Mini Window that loads after it was sent.
    pub fn last(&self) -> Option<Summons> {
        lock(&self.last).clone()
    }
}

/// Where the settings are kept in the data directory, or why they cannot be.
fn settings_file(data: &DataDirectoryView) -> Result<PathBuf, String> {
    match &data.problem {
        Some(problem) => Err(problem.clone()),
        None => Ok(data.path.join(settings::FILE_NAME)),
    }
}

const ROLES: [Role; 2] = [Role::LookUpSelection, Role::ShowMainWindow];

fn role_name(role: Role) -> &'static str {
    match role {
        Role::LookUpSelection => "lookUpSelection",
        Role::ShowMainWindow => "showMainWindow",
    }
}

/// The global-shortcut plugin, wired to the Mini Window's two shortcuts.
pub fn shortcut_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let Some(mini) = app.try_state::<Mini>() else {
                return;
            };
            let pressed = {
                let kept = lock(&mini.kept);
                ROLES
                    .into_iter()
                    .find(|role| kept.settings.shortcut(*role) == Some(*shortcut))
            };
            match pressed {
                Some(Role::LookUpSelection) => {
                    let app = app.clone();
                    // Copying waits for the application in front; the event loop must not.
                    std::thread::spawn(move || summon_selection(&app));
                }
                Some(Role::ShowMainWindow) => show_main(app),
                None => {}
            }
        })
        .build()
}

/// Builds the (hidden) Mini Window from its configuration, registers the shortcuts and
/// starts clipboard watching.
pub fn set_up(app: &App, data: &DataDirectoryView) -> tauri::Result<()> {
    app.manage(Mini::load(data));
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MINI)
        .expect("tauri.conf.json declares the Mini Window")
        .clone();
    let window = WebviewWindowBuilder::from_config(app.handle(), &config)?.build()?;
    // Closing (Alt+F4, say) puts it away like Esc; it is summoned again, not rebuilt.
    let handle = app.handle().clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            close(&handle);
        }
    });
    let handle = app.handle().clone();
    register(&handle, [None, None]);
    watch_clipboard(handle);
    Ok(())
}

/// Registers the shortcuts the settings ask for in place of `before` (one for each of
/// [`ROLES`]); records those the system refuses as unavailable.
fn register<R: Runtime>(app: &AppHandle<R>, before: [Option<Shortcut>; 2]) {
    let mini = app.state::<Mini>();
    let shortcuts = app.global_shortcut();
    let wanted = ROLES.map(|role| lock(&mini.kept).settings.shortcut(role));
    let refused = ROLES.map(|role| lock(&mini.kept).unavailable.contains(&role));
    let (gone, changed) = handover(before, wanted, refused);
    // All the old ones go first: the two may have changed places.
    for old in gone {
        if shortcuts.is_registered(old) {
            let _ = shortcuts.unregister(old);
        }
    }
    for at in changed {
        let taken = wanted[at].is_some_and(|shortcut| shortcuts.register(shortcut).is_err());
        let unavailable = &mut lock(&mini.kept).unavailable;
        unavailable.retain(|role| *role != ROLES[at]);
        if taken {
            unavailable.push(ROLES[at]);
        }
    }
}

/// The shortcuts to let go of and the roles (by their place in [`ROLES`]) to register, for
/// the system to follow from `before` to `wanted`, where it had `refused` some before.
fn handover(
    before: [Option<Shortcut>; 2],
    wanted: [Option<Shortcut>; 2],
    refused: [bool; 2],
) -> (Vec<Shortcut>, Vec<usize>) {
    let (changed, same): (Vec<usize>, Vec<usize>) =
        (0..ROLES.len()).partition(|&at| wanted[at] != before[at] || refused[at]);
    // A file edited by hand may give both roles one shortcut, which only the first one has:
    // giving the second another must not take it from the first.
    let gone = changed
        .iter()
        .filter_map(|&at| before[at])
        .filter(|&old| !same.iter().any(|&at| wanted[at] == Some(old)))
        .collect();
    (gone, changed)
}

/// Makes `change` to the settings and has the system follow.
fn change_settings<R: Runtime>(
    app: &AppHandle<R>,
    change: impl FnOnce(&mut MiniSettings) -> Result<(), String>,
) -> Result<MiniSettingsView, String> {
    let mini = app.state::<Mini>();
    let _one_at_a_time = lock(&mini.changing);
    follow(app, change)
}

/// [`change_settings`], for one who holds `changing` already.
fn follow<R: Runtime>(
    app: &AppHandle<R>,
    change: impl FnOnce(&mut MiniSettings) -> Result<(), String>,
) -> Result<MiniSettingsView, String> {
    let mini = app.state::<Mini>();
    let (before, changed) = {
        let settings = &mut lock(&mini.kept).settings;
        let before = ROLES.map(|role| settings.shortcut(role));
        (before, change(settings))
    };
    // Even when the change was refused: the file may have been read at last.
    register(app, before);
    changed.map(|()| mini.view())
}

/// Has `replace` put another data directory in place, then reads the settings from there.
/// No setting changes meanwhile, or the change could be left behind in the old one.
pub fn through<R: Runtime, E>(
    app: &AppHandle<R>,
    replace: impl FnOnce() -> Result<DataDirectoryView, E>,
) -> Result<DataDirectoryView, E> {
    let mini = app.state::<Mini>();
    let _no_change = lock(&mini.changing);
    let data = replace()?;
    // A file that cannot be read is said in the settings themselves.
    let _ = follow(app, |settings| {
        *settings = MiniSettings::load(settings_file(&data));
        Ok(())
    });
    Ok(data)
}

/// Changes a shortcut; `None` turns it off.
pub fn set_shortcut<R: Runtime>(
    app: &AppHandle<R>,
    role: Role,
    accelerator: Option<&str>,
) -> Result<MiniSettingsView, String> {
    change_settings(app, |settings| settings.set_shortcut(role, accelerator))
}

pub fn set_watch_clipboard<R: Runtime>(
    app: &AppHandle<R>,
    on: bool,
) -> Result<MiniSettingsView, String> {
    change_settings(app, |settings| settings.set_watch_clipboard(on))
}

/// The shortcut was pressed: copy the selection in the application in front and look it
/// up. With nothing selected the Mini Window opens empty, ready to type in.
fn summon_selection<R: Runtime>(app: &AppHandle<R>) {
    let mini = app.state::<Mini>();
    if mini.capturing.swap(true, Ordering::SeqCst) {
        return; // the reader pressed it twice; the first capture answers
    }
    let focus = Focus::now();
    let text = selected_text();
    // Where the selection is, while the application in front still shows it.
    let anchor = text.as_ref().and_then(|_| selection_bounds());
    mini.restored.store(clipboard_count(), Ordering::SeqCst);
    mini.capturing.store(false, Ordering::SeqCst);
    summon(app, text.unwrap_or_default(), focus, anchor);
}

/// Opens the Mini Window beside the selection whose bounds on screen are `anchor`, or
/// beside the pointer when they are not known, and looks `text` up there.
fn summon<R: Runtime>(
    app: &AppHandle<R>,
    text: String,
    focus: Option<Focus>,
    anchor: Option<Area>,
) {
    let Some(window) = app.get_webview_window(MINI) else {
        return;
    };
    let mini = app.state::<Mini>();
    // Summoned again from the Mini Window itself, the reader still came from where they were.
    if !window.is_focused().unwrap_or(false) {
        *lock(&mini.focus) = focus;
    }
    let position = anchor
        .and_then(|selection| position_beside(app, &window, Anchor::Selection(selection)))
        .or_else(|| {
            let pointer = app.cursor_position().ok()?;
            let pointer = (pointer.x.round() as i32, pointer.y.round() as i32);
            position_beside(app, &window, Anchor::Pointer(pointer))
        });
    if let Some(position) = position {
        let _ = window.set_position(position);
    }
    let summons = Summons {
        text,
        serial: mini.serial.fetch_add(1, Ordering::SeqCst) + 1,
    };
    *lock(&mini.last) = Some(summons.clone());
    let _ = app.emit_to(MINI, SUMMONED_EVENT, summons);
    let _ = window.show();
    let _ = window.set_focus();
}

/// What the Mini Window opens beside.
#[derive(Debug, Clone, Copy)]
enum Anchor {
    /// The selection's bounds on screen.
    Selection(Area),
    /// The pointer, standing for a selection whose bounds are not known.
    Pointer((i32, i32)),
}

/// Where the Mini Window goes beside `anchor`, on the screen the anchor is on; `None`
/// when that is on no screen.
fn position_beside<R: Runtime>(
    app: &AppHandle<R>,
    window: &tauri::WebviewWindow<R>,
    anchor: Anchor,
) -> Option<PhysicalPosition<i32>> {
    let (x, y) = match anchor {
        Anchor::Selection(area) => (
            area.x + area.width as i32 / 2,
            area.y + area.height as i32 / 2,
        ),
        Anchor::Pointer(point) => point,
    };
    let monitor = app.monitor_from_point(f64::from(x), f64::from(y)).ok()??;
    let area = monitor.work_area();
    let size = window.outer_size().ok()?;
    // The window takes the scale of the screen it moves to.
    let ratio = monitor.scale_factor() / window.scale_factor().unwrap_or(1.0);
    let size = (
        (f64::from(size.width) * ratio).round() as u32,
        (f64::from(size.height) * ratio).round() as u32,
    );
    let work_area = Area {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
    };
    let (x, y) = match anchor {
        Anchor::Selection(selection) => {
            placement::beside_selection(selection, size, work_area, monitor.scale_factor())
        }
        Anchor::Pointer(pointer) => {
            placement::place(pointer, size, work_area, monitor.scale_factor())
        }
    };
    Some(PhysicalPosition::new(x, y))
}

/// Esc: the Mini Window goes and the reader is back where they were.
pub fn close<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MINI) {
        let _ = window.hide();
    }
    let focus = lock(&app.state::<Mini>().focus).take();
    match focus {
        Some(focus) => focus.give_back(app),
        None => {
            if let Some(main) = app.get_webview_window(MAIN)
                && main.is_visible().unwrap_or(false)
            {
                let _ = main.set_focus();
            }
        }
    }
}

/// "Open in main window": the Mini Window goes, the main window comes forward and looks
/// `headword` up.
pub fn open_in_main<R: Runtime>(app: &AppHandle<R>, headword: &str) {
    if let Some(window) = app.get_webview_window(MINI) {
        let _ = window.hide();
    }
    lock(&app.state::<Mini>().focus).take();
    show_main(app);
    let _ = app.emit_to(MAIN, OPEN_EVENT, headword);
}

/// Brings the main window forward.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(main) = app.get_webview_window(MAIN) {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// Has closing the main window put it away while the reader can still summon OpenDict: the
/// Mini Window goes on answering, and the shortcut, "Open in main window" or starting
/// OpenDict again bring the main window back as it was. With nothing left to summon it by,
/// OpenDict quits.
pub fn keep_main(app: &App) {
    let Some(main) = app.get_webview_window(MAIN) else {
        return;
    };
    let window = main.clone();
    main.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if window.state::<Mini>().within_reach() {
                let _ = window.hide();
            } else {
                quit(window.app_handle());
            }
        }
    });
}

/// How long the interface has, when OpenDict ends, to keep what the reader was writing.
const LAST_WORDS: Duration = Duration::from_millis(300);

/// Ends OpenDict. A note the reader is still writing is kept when its field loses the
/// focus, so the windows go first and the process a moment later.
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    for window in app.webview_windows().values() {
        let _ = window.eval("document.activeElement?.blur()");
        let _ = window.hide();
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(LAST_WORDS);
        app.exit(0);
    });
}

/// How often the clipboard is checked while clipboard watching is on.
const WATCH_INTERVAL: Duration = Duration::from_millis(400);

/// Clipboard watching: while the reader has it on, whatever they copy (as text) is
/// looked up in the Mini Window. The copies and restores of the shortcut's own captures
/// do not count.
fn watch_clipboard<R: Runtime>(app: AppHandle<R>) {
    std::thread::spawn(move || {
        // The change count when last checked; none while watching is off, so turning it
        // on does not look up what was copied before.
        let mut seen = None;
        loop {
            std::thread::sleep(WATCH_INTERVAL);
            let mini = app.state::<Mini>();
            if !lock(&mini.kept).settings.watch_clipboard() {
                seen = None;
                continue;
            }
            if mini.capturing.load(Ordering::SeqCst) {
                continue;
            }
            let now = clipboard_count();
            if seen.replace(now).is_none_or(|before| before == now) {
                continue;
            }
            if now == mini.restored.load(Ordering::SeqCst) {
                continue;
            }
            if let Some(text) = clipboard_text().as_deref().and_then(selection::query_from) {
                summon(&app, text, Focus::now(), None);
            }
        }
    });
}

/// Where the reader was, to give focus back to.
#[derive(Debug, Clone, Copy)]
struct Focus {
    #[cfg(target_os = "windows")]
    window: windows::Focus,
}

impl Focus {
    #[cfg(target_os = "windows")]
    fn now() -> Option<Focus> {
        windows::focus().map(|window| Focus { window })
    }

    /// On macOS and Linux, the reader was in some application; which one is the
    /// system's to remember.
    #[cfg(not(target_os = "windows"))]
    fn now() -> Option<Focus> {
        Some(Focus {})
    }

    #[cfg(target_os = "windows")]
    fn give_back<R: Runtime>(self, _app: &AppHandle<R>) {
        windows::give_back(self.window);
    }

    /// macOS gives focus back to the application the reader was in when OpenDict hides,
    /// unless the main window is open: then it is the one that comes forward.
    #[cfg(target_os = "macos")]
    fn give_back<R: Runtime>(self, app: &AppHandle<R>) {
        let main_open = app
            .get_webview_window(MAIN)
            .is_some_and(|main| main.is_visible().unwrap_or(false));
        if !main_open {
            let _ = app.hide();
        }
    }

    /// The window manager gives focus to the window under the Mini Window.
    #[cfg(target_os = "linux")]
    fn give_back<R: Runtime>(self, _app: &AppHandle<R>) {}
}

/// The bounds on screen of the selection in the application in front (UI Automation, or
/// its caret).
#[cfg(target_os = "windows")]
fn selection_bounds() -> Option<Area> {
    uia::selection_bounds()
}

/// Not known on macOS and Linux: the Mini Window opens by the pointer.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn selection_bounds() -> Option<Area> {
    None
}

#[cfg(target_os = "windows")]
fn selected_text() -> Option<String> {
    selection::capture(
        &mut windows::SystemClipboard,
        &mut windows::SystemKeyboard,
        &mut std::thread::sleep,
    )
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn selected_text() -> Option<String> {
    unix::selected_text()
}

#[cfg(target_os = "windows")]
fn clipboard_count() -> u64 {
    use selection::Clipboard;
    windows::SystemClipboard.change_count()
}

#[cfg(target_os = "windows")]
fn clipboard_text() -> Option<String> {
    use selection::Clipboard;
    windows::SystemClipboard.text()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn clipboard_count() -> u64 {
    unix::clipboard_count()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn clipboard_text() -> Option<String> {
    unix::clipboard_text()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    /// OpenDict is closed to the Mini Window only while one of its shortcuts works, so one
    /// that works must not be let go of for the sake of the other.
    #[test]
    fn a_shortcut_that_one_role_keeps_is_not_let_go_of_for_the_other() {
        let [d, o] = ["Control+Alt+KeyD", "Control+Alt+KeyO"]
            .map(|text| Some(Shortcut::from_str(text).unwrap()));
        let no = [false, false];
        // Nothing to do, one changed, one turned off, the two swapped.
        assert_eq!(handover([d, o], [d, o], no), (vec![], vec![]));
        assert_eq!(handover([d, None], [d, o], no), (vec![], vec![1]));
        assert_eq!(handover([d, o], [d, None], no), (vec![o.unwrap()], vec![1]));
        let both = vec![d.unwrap(), o.unwrap()];
        assert_eq!(handover([d, o], [o, d], no), (both, vec![0, 1]));
        // One the system refused is tried again.
        assert_eq!(
            handover([d, o], [d, o], [false, true]),
            (vec![o.unwrap()], vec![1])
        );
        // Both roles had the same in the file, and only the first one got it.
        assert_eq!(
            handover([d, d], [d, o], [false, true]),
            (vec![], vec![1]),
            "the first one still has it"
        );
    }
}
