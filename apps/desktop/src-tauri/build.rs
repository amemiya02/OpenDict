//! Every `#[tauri::command]` is declared to Tauri, so that each needs an explicit permission
//! in `capabilities/` and nothing is callable by accident. The list is read from the source,
//! so a new command cannot be forgotten here.

const SOURCES: [&str; 2] = ["src/commands.rs", "src/window.rs"];

fn main() {
    let mut commands: Vec<&'static str> = Vec::new();
    for source in SOURCES {
        println!("cargo::rerun-if-changed={source}");
        let text = std::fs::read_to_string(source).expect("the command sources are here");
        // Tauri wants them for as long as the build runs.
        let text: &'static str = text.leak();
        for declared in text.split("\n#[tauri::command").skip(1) {
            let (_, name) = declared.split_once("fn ").expect("a command is a function");
            let end = name.find('(').expect("a command has parameters");
            commands.push(&name[..end]);
        }
    }
    let manifest = tauri_build::AppManifest::new().commands(commands.leak());
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
