//! The Mini Window's settings: its two global shortcuts and clipboard watching, kept in
//! `mini-window.json` in the data directory. They belong to the desktop shell, not to the
//! core, which knows nothing of global shortcuts.

use std::path::{Path, PathBuf};
use std::str::FromStr;

use opendict_core::JsonFile;
use serde::{Deserialize, Serialize};
use tauri_plugin_global_shortcut::{Modifiers, Shortcut};

/// The settings file's name in the data directory.
pub const FILE_NAME: &str = "mini-window.json";

/// The two global shortcuts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// Copies the selection in any application and looks it up in the Mini Window.
    LookUpSelection,
    /// Brings the main window forward.
    ShowMainWindow,
}

/// The Mini Window's settings, saved as soon as they change.
#[derive(Debug, Clone)]
pub struct MiniSettings {
    /// Where they are kept, or why there is no data directory to keep them in.
    file: Result<PathBuf, String>,
    /// What the file holds; every default when it could not be read.
    stored: JsonFile<Stored>,
    /// Why it could not be read.
    problem: Option<String>,
}

/// As the file holds them. A shortcut is an accelerator such as `Control+Alt+KeyD`; an
/// empty one is turned off. A shortcut the file does not mention has its default.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    #[serde(default = "default_look_up_selection")]
    look_up_selection: String,
    #[serde(default = "default_show_main_window")]
    show_main_window: String,
    /// Looks up whatever the reader copies. Off unless the reader turns it on.
    #[serde(default)]
    watch_clipboard: bool,
}

impl Default for Stored {
    fn default() -> Self {
        Stored {
            look_up_selection: default_look_up_selection(),
            show_main_window: default_show_main_window(),
            watch_clipboard: false,
        }
    }
}

/// ⌘ on macOS, Ctrl elsewhere: the modifier the platform's own shortcuts use.
#[cfg(target_os = "macos")]
const PRIMARY: &str = "Super";
#[cfg(not(target_os = "macos"))]
const PRIMARY: &str = "Control";

fn default_look_up_selection() -> String {
    format!("{PRIMARY}+Alt+KeyD")
}

fn default_show_main_window() -> String {
    format!("{PRIMARY}+Alt+KeyO")
}

/// The settings as the interface shows them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    /// Accelerators such as `Control+Alt+KeyD`; null when turned off.
    pub look_up_selection: Option<String>,
    pub show_main_window: Option<String>,
    pub watch_clipboard: bool,
}

impl MiniSettings {
    /// Reads the settings from `file`. A missing file means every default. So does one
    /// that cannot be read, or that there is no data directory for, as long as that lasts:
    /// see [`MiniSettings::problem`].
    pub fn load(file: Result<PathBuf, String>) -> MiniSettings {
        let read = match &file {
            Ok(file) => JsonFile::load(file).map_err(|error| error.to_string()),
            Err(problem) => Err(problem.clone()),
        };
        let (stored, problem) = match read {
            Ok(stored) => (stored, None),
            Err(problem) => (JsonFile::in_memory(Stored::default()), Some(problem)),
        };
        MiniSettings {
            file,
            stored,
            problem,
        }
    }

    /// Why the settings could not be read, if they could not.
    pub fn problem(&self) -> Option<&str> {
        self.problem.as_deref()
    }

    /// Tries a file that could not be read again before anything is changed: another
    /// program may have had it open for a moment. While it cannot be read nothing is
    /// changed either, since saving would lose what it holds, or make a data directory that
    /// is only away for now look like a new and empty one.
    fn read_if_need_be(&mut self) -> Result<(), String> {
        if self.problem.is_some() {
            *self = MiniSettings::load(self.file.clone());
        }
        self.problem.clone().map_or(Ok(()), Err)
    }

    /// Where the settings file went when it was found damaged.
    pub fn set_aside(&self) -> Option<&Path> {
        self.stored.set_aside()
    }

    /// The shortcut for `role`, or `None` when it is turned off (or the file holds one
    /// that cannot be read).
    pub fn shortcut(&self, role: Role) -> Option<Shortcut> {
        let accelerator = self.accelerator(role);
        if accelerator.is_empty() {
            return None;
        }
        Shortcut::from_str(accelerator).ok()
    }

    fn accelerator(&self, role: Role) -> &str {
        match role {
            Role::LookUpSelection => &self.stored.look_up_selection,
            Role::ShowMainWindow => &self.stored.show_main_window,
        }
    }

    pub fn watch_clipboard(&self) -> bool {
        self.stored.watch_clipboard
    }

    pub fn view(&self) -> SettingsView {
        SettingsView {
            look_up_selection: self.shortcut(Role::LookUpSelection).map(accelerator),
            show_main_window: self.shortcut(Role::ShowMainWindow).map(accelerator),
            watch_clipboard: self.stored.watch_clipboard,
        }
    }

    /// Changes the shortcut for `role` and saves; `None` (or an empty accelerator) turns
    /// it off. A shortcut needs a modifier and one other key, and the two shortcuts must
    /// differ. Nothing changes if the shortcut is refused.
    pub fn set_shortcut(&mut self, role: Role, accelerator: Option<&str>) -> Result<(), String> {
        self.read_if_need_be()?;
        let text = match accelerator.map(str::trim).filter(|text| !text.is_empty()) {
            None => String::new(),
            Some(text) => {
                let shortcut = parse(text)?;
                let other = match role {
                    Role::LookUpSelection => Role::ShowMainWindow,
                    Role::ShowMainWindow => Role::LookUpSelection,
                };
                if self.shortcut(other) == Some(shortcut) {
                    return Err(format!("{text} is already the other shortcut"));
                }
                self::accelerator(shortcut)
            }
        };
        self.change(|stored| match role {
            Role::LookUpSelection => stored.look_up_selection = text,
            Role::ShowMainWindow => stored.show_main_window = text,
        })
    }

    pub fn set_watch_clipboard(&mut self, on: bool) -> Result<(), String> {
        self.read_if_need_be()?;
        self.change(|stored| stored.watch_clipboard = on)
    }

    fn change(&mut self, change: impl FnOnce(&mut Stored)) -> Result<(), String> {
        self.stored
            .change(|stored| {
                change(stored);
                Ok(())
            })
            .map_err(|error| error.to_string())
    }
}

/// A shortcut the reader may use: a modifier and one other key.
fn parse(text: &str) -> Result<Shortcut, String> {
    let shortcut =
        Shortcut::from_str(text).map_err(|error| format!("{text} is not a shortcut ({error})"))?;
    if shortcut.mods.is_empty() {
        return Err(format!("{text} needs Ctrl, Alt, Shift or ⌘ with it"));
    }
    Ok(shortcut)
}

/// The accelerator for `shortcut`, modifiers in a fixed order, then the key's code.
pub fn accelerator(shortcut: Shortcut) -> String {
    let mut parts = Vec::new();
    for (modifier, name) in [
        (Modifiers::CONTROL, "Control"),
        (Modifiers::ALT, "Alt"),
        (Modifiers::SHIFT, "Shift"),
        (Modifiers::SUPER, "Super"),
    ] {
        if shortcut.mods.contains(modifier) {
            parts.push(name.to_owned());
        }
    }
    parts.push(shortcut.key.to_string());
    parts.join("+")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings_in(dir: &tempfile::TempDir) -> MiniSettings {
        let settings = MiniSettings::load(Ok(dir.path().join(FILE_NAME)));
        assert_eq!(settings.problem(), None);
        settings
    }

    #[test]
    fn by_default_ctrl_alt_d_looks_up_ctrl_alt_o_shows_the_main_window_and_the_clipboard_is_not_watched()
     {
        let dir = tempfile::tempdir().unwrap();
        let settings = settings_in(&dir);
        assert_eq!(
            settings.shortcut(Role::LookUpSelection),
            Some(Shortcut::from_str("CommandOrControl+Alt+D").unwrap())
        );
        assert_eq!(
            settings.shortcut(Role::ShowMainWindow),
            Some(Shortcut::from_str("CommandOrControl+Alt+O").unwrap())
        );
        assert!(!settings.watch_clipboard());
        assert!(
            !dir.path().join(FILE_NAME).exists(),
            "nothing is written until a change"
        );
    }

    #[test]
    fn a_changed_shortcut_is_kept_in_the_data_directory() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = settings_in(&dir);
        settings
            .set_shortcut(Role::LookUpSelection, Some("shift+ctrl+F9"))
            .unwrap();
        assert_eq!(
            settings.view().look_up_selection.as_deref(),
            Some("Control+Shift+F9")
        );

        let again = settings_in(&dir);
        assert_eq!(
            again.shortcut(Role::LookUpSelection),
            Some(Shortcut::from_str("Ctrl+Shift+F9").unwrap())
        );
        assert_eq!(
            again.shortcut(Role::ShowMainWindow),
            Some(Shortcut::from_str("CommandOrControl+Alt+O").unwrap()),
            "the other shortcut keeps its default"
        );
    }

    #[test]
    fn a_shortcut_without_a_modifier_or_not_a_shortcut_at_all_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = settings_in(&dir);
        for refused in ["KeyD", "Control+Alt+", "Control+Alt+NoSuchKey", "Alt+D+E"] {
            assert!(
                settings
                    .set_shortcut(Role::LookUpSelection, Some(refused))
                    .is_err(),
                "{refused}"
            );
        }
        assert_eq!(
            settings.shortcut(Role::LookUpSelection),
            Some(Shortcut::from_str("CommandOrControl+Alt+D").unwrap())
        );
        assert!(!dir.path().join(FILE_NAME).exists());
    }

    #[test]
    fn the_two_shortcuts_must_differ() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = settings_in(&dir);
        let error = settings
            .set_shortcut(Role::ShowMainWindow, Some("CommandOrControl+Alt+KeyD"))
            .unwrap_err();
        assert!(error.contains("other shortcut"), "{error}");
        assert_eq!(
            settings.shortcut(Role::ShowMainWindow),
            Some(Shortcut::from_str("CommandOrControl+Alt+O").unwrap())
        );
    }

    #[test]
    fn a_shortcut_can_be_turned_off() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = settings_in(&dir);
        settings.set_shortcut(Role::ShowMainWindow, None).unwrap();
        assert_eq!(settings.shortcut(Role::ShowMainWindow), None);
        assert_eq!(settings.view().show_main_window, None);
        assert_eq!(settings_in(&dir).shortcut(Role::ShowMainWindow), None);
    }

    #[test]
    fn clipboard_watching_is_kept_once_turned_on() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = settings_in(&dir);
        settings.set_watch_clipboard(true).unwrap();
        assert!(settings.view().watch_clipboard);
        assert!(settings_in(&dir).watch_clipboard());
    }

    #[test]
    fn a_damaged_file_is_set_aside_and_gives_the_defaults() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE_NAME), "{ not json").unwrap();

        let settings = settings_in(&dir);

        assert_eq!(settings.view(), settings_in(&dir).view());
        assert!(settings.set_aside().is_some_and(Path::exists));
        assert!(!settings.watch_clipboard());
        assert_eq!(
            settings.shortcut(Role::LookUpSelection),
            Some(Shortcut::from_str("CommandOrControl+Alt+D").unwrap())
        );
    }

    #[test]
    fn a_file_that_cannot_be_read_is_tried_again_and_never_written_over() {
        let dir = tempfile::tempdir().unwrap();
        settings_in(&dir)
            .set_shortcut(Role::ShowMainWindow, None)
            .unwrap();
        let file = dir.path().join(FILE_NAME);
        let away = dir.path().join("away");
        // A folder in its place cannot be read as a file, like one another program holds.
        std::fs::rename(&file, &away).unwrap();
        std::fs::create_dir(&file).unwrap();
        let mut settings = MiniSettings::load(Ok(file.clone()));
        assert!(settings.problem().is_some());
        assert!(settings.set_watch_clipboard(true).is_err());
        assert!(!settings.watch_clipboard(), "it would not have been kept");

        std::fs::remove_dir(&file).unwrap();
        std::fs::rename(&away, &file).unwrap();
        settings.set_watch_clipboard(true).unwrap();

        assert_eq!(settings.problem(), None);
        for settings in [settings, settings_in(&dir)] {
            assert!(settings.watch_clipboard());
            assert_eq!(settings.shortcut(Role::ShowMainWindow), None);
        }
    }

    /// A synced folder that is away for now, or a drive that is not there: a settings file
    /// made in its place would pass for the reader's data, empty, at the next start.
    #[test]
    fn nothing_is_changed_or_written_while_there_is_no_data_directory() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = MiniSettings::load(Err("it is not there".to_owned()));
        assert_eq!(settings.problem(), Some("it is not there"));
        let refused = Err("it is not there".to_owned());
        assert_eq!(settings.set_watch_clipboard(true), refused);
        assert_eq!(settings.set_shortcut(Role::ShowMainWindow, None), refused);
        assert_eq!(settings.view(), settings_in(&dir).view());
    }

    #[test]
    fn the_interface_names_the_shortcuts_in_camel_case() {
        assert_eq!(
            serde_json::from_str::<Role>("\"lookUpSelection\"").unwrap(),
            Role::LookUpSelection
        );
        assert_eq!(
            serde_json::from_str::<Role>("\"showMainWindow\"").unwrap(),
            Role::ShowMainWindow
        );
    }
}
