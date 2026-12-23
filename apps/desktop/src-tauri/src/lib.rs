//! The OpenDict desktop shell: Tauri commands mapped thinly onto `opendict-core`.

mod commands;
mod entry_protocol;
mod ipc;
mod mini;
mod state;
mod window;

use tauri::Manager;

use state::AppState;

/// Environment variable naming one Library Folder to use instead of the reader's Library,
/// kept in memory only (used by tests and development).
pub const LIBRARY_FOLDER_ENV: &str = "OPENDICT_LIBRARY_FOLDER";

/// Environment variable that overrides the app's home folder: where the reader's data
/// starts, and where a moved data directory is recorded (used by tests and development).
pub const DATA_DIR_ENV: &str = "OPENDICT_DATA_DIR";

/// Environment variable naming a folder that Word Books are exported into without asking
/// the reader where (used by tests).
pub const EXPORT_DIR_ENV: &str = "OPENDICT_EXPORT_DIR";

/// Environment variable naming the folder the reader is taken to have chosen when asked
/// for a folder, without asking (used by tests).
pub const PICK_FOLDER_ENV: &str = "OPENDICT_PICK_FOLDER";

/// Environment variable naming the port on which a test build's webviews accept the
/// DevTools protocol, for the end-to-end tests. Ignored by release builds.
pub const E2E_DEBUG_PORT_ENV: &str = "OPENDICT_E2E_DEBUG_PORT";

/// Test builds on Windows only: every window's webview opens the DevTools protocol on the
/// port the end-to-end tests asked for. All webviews sharing a WebView2 browser need the
/// same arguments, so every window gets them. Tauri's own default arguments are kept,
/// since a value of ours replaces them.
#[cfg(all(windows, debug_assertions))]
fn open_e2e_debug_port(context: &mut tauri::Context<tauri::Wry>) {
    let Some(port) = std::env::var(E2E_DEBUG_PORT_ENV)
        .ok()
        .and_then(|port| port.parse::<u16>().ok())
    else {
        return;
    };
    let args = format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
         --remote-debugging-port={port} --lang=en-US"
    );
    for window in &mut context.config_mut().app.windows {
        window.additional_browser_args = Some(args.clone());
    }
}

/// Two copies of the app on the same data would each save what they hold over what the
/// other saved. Starting it again therefore brings the running one forward instead. A copy
/// with data of its own (`OPENDICT_DATA_DIR`) is an app of its own; so is a development
/// build, which would otherwise only bring the installed OpenDict forward, and share its
/// data.
fn name_the_instance(context: &mut tauri::Context<tauri::Wry>) {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let identifier = &mut context.config_mut().identifier;
    if cfg!(debug_assertions) {
        identifier.push_str(".dev");
    }
    if let Some(dir) = std::env::var_os(DATA_DIR_ENV) {
        let mut hasher = DefaultHasher::new();
        dir.hash(&mut hasher);
        identifier.push_str(&format!(".data{:x}", hasher.finish()));
    }
}

pub fn run() {
    let mut context = tauri::generate_context!();
    name_the_instance(&mut context);
    #[cfg(all(windows, debug_assertions))]
    open_e2e_debug_port(&mut context);

    let builder = tauri::Builder::default();
    // First of all plugins, so that a second copy ends before it has read or written anything.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        mini::show_main(app);
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(mini::shortcut_plugin())
        .plugin(entry_protocol::frame_guard())
        .register_asynchronous_uri_scheme_protocol(
            entry_protocol::SCHEME,
            |context, request, responder| {
                let app = context.app_handle().clone();
                std::thread::spawn(move || match app.try_state::<AppState>() {
                    Some(state) => responder.respond(entry_protocol::respond(&state, &request)),
                    None => responder.respond(entry_protocol::not_ready()),
                });
            },
        )
        .setup(|app| {
            // Updates come from GitHub Releases, checked by the interface (see UpdateNotice.tsx).
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            let override_folder = std::env::var_os(LIBRARY_FOLDER_ENV).map(Into::into);
            let home = match std::env::var_os(DATA_DIR_ENV) {
                Some(dir) => dir.into(),
                None => app.path().app_data_dir()?,
            };
            let state = AppState::load(&home, override_folder);
            let appearance = state.appearance();
            let data = state.data_directory();
            let (handle, indexed) = (app.handle().clone(), state.clone());
            // Waits for the Library to be opened, which the window does not.
            std::thread::spawn(move || commands::start_indexing(&handle, &indexed));
            app.manage(state);
            let chrome = window::build_main(app)?;
            app.manage(chrome);
            mini::set_up(app, &data)?;
            mini::keep_main(app);
            // The reader's theme and zoom from the last session, as soon as the windows are
            // there (the Mini Window too): their frames and Mica follow the theme.
            commands::apply_theme(app.handle(), appearance.theme);
            commands::apply_zoom(app.handle(), appearance.zoom);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window::window_chrome,
            commands::look_up,
            commands::suggest,
            commands::suggest_after,
            commands::elsewhere,
            commands::library,
            commands::change_library,
            commands::choose_folder,
            commands::add_library_folder,
            commands::remove_library_folder,
            commands::rescan_library,
            commands::register_dictionary,
            commands::index_library,
            commands::cancel_indexing,
            commands::history,
            commands::change_history,
            commands::word_books,
            commands::change_word_books,
            commands::export_word_book,
            commands::appearance,
            commands::change_appearance,
            commands::set_allow_network,
            commands::set_as_authored,
            commands::set_aside,
            commands::data_directory,
            commands::move_data_directory,
            commands::use_data_directory,
            commands::mini_summons,
            commands::close_mini,
            commands::open_in_main,
            commands::quit,
            commands::mini_settings,
            commands::set_shortcut,
            commands::set_watch_clipboard,
        ])
        .build(context)
        .expect("OpenDict failed to start")
        .run(|_app, _event| {
            // A click on the Dock icon while the main window is closed.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                mini::show_main(_app);
            }
        });
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    /// A command that is not handled, or that no window may call, fails only when it is
    /// called; a permission for one that is gone fails nothing at all.
    #[test]
    fn every_command_may_be_called_by_some_window_and_no_other_is_named() {
        let sources = [include_str!("commands.rs"), include_str!("window.rs")];
        let commands: BTreeSet<String> = sources
            .iter()
            .flat_map(|source| source.split("\n#[tauri::command").skip(1))
            .map(|declared| {
                let (_, name) = declared.split_once("fn ").unwrap();
                format!(
                    "allow-{}",
                    name.split('(').next().unwrap().replace('_', "-")
                )
            })
            .collect();
        let (_, handled) = include_str!("lib.rs")
            .split_once("tauri::generate_handler![")
            .unwrap();
        let handled: BTreeSet<String> = handled
            .split_once(']')
            .unwrap()
            .0
            .split(',')
            .filter_map(|command| command.trim().rsplit_once("::"))
            .map(|(_, name)| format!("allow-{}", name.replace('_', "-")))
            .collect();
        assert_eq!(handled, commands);
        let capabilities = [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/mini.json"),
        ];
        let allowed: BTreeSet<String> = capabilities
            .iter()
            .flat_map(|text| {
                let capability: serde_json::Value = serde_json::from_str(text).unwrap();
                capability["permissions"].as_array().unwrap().clone()
            })
            .map(|permission| permission.as_str().unwrap().to_owned())
            .filter(|permission| permission.starts_with("allow-"))
            .collect();
        assert_eq!(allowed, commands);
        // The build writes a permission file for every command, but leaves those of commands
        // that are gone.
        let generated = concat!(env!("CARGO_MANIFEST_DIR"), "/permissions/autogenerated");
        let generated: BTreeSet<String> = std::fs::read_dir(generated)
            .unwrap()
            .map(|file| file.unwrap().path())
            .map(|path| {
                format!(
                    "allow-{}",
                    path.file_stem()
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .replace('_', "-")
                )
            })
            .collect();
        assert_eq!(
            generated, commands,
            "stale files in permissions/autogenerated"
        );
    }
}
