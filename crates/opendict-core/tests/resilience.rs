//! What goes wrong in one place stays there: a damaged Dictionary, a folder that cannot be
//! read or a file that cannot be written never takes the rest of the Library with it.

use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use opendict_core::{
    Appearance, AppearanceChange, DictionaryFormat, DictionaryReader, FormatError, History,
    Library, Location, OpenError, Preferences, RawRecord, Theme, pronunciation,
    without_resource_hints,
};
use opendict_mdict_fixture::MdxBuilder;

/// Dictionaries that open and index, but whose records cannot be read: a file cut short
/// after its headwords, or a drive that went away.
struct Damaged;

struct DamagedReader(String);

impl DictionaryFormat for Damaged {
    fn recognises(&self, path: &Path) -> bool {
        path.extension().is_some_and(|ext| ext == "damaged")
    }

    fn open(&self, path: &Path) -> Result<Box<dyn DictionaryReader>, OpenError> {
        let title = path.file_stem().unwrap().to_string_lossy().into_owned();
        Ok(Box::new(DamagedReader(title)))
    }
}

impl DictionaryReader for DamagedReader {
    fn title(&self) -> &str {
        &self.0
    }

    fn entry_count(&self) -> usize {
        1
    }

    fn headwords(
        &self,
        progress: &mut dyn FnMut(usize) -> ControlFlow<()>,
    ) -> Result<Option<Vec<(String, Location)>>, FormatError> {
        let _ = progress(1);
        Ok(Some(vec![(
            "apple".to_owned(),
            Location { start: 0, end: 1 },
        )]))
    }

    fn record(&self, _: Location) -> Result<RawRecord, FormatError> {
        Err(FormatError("the file is damaged".to_owned()))
    }
}

fn sample(title: &str) -> MdxBuilder {
    MdxBuilder::new()
        .title(title)
        .entry("apple", "<p>a round fruit (sample)</p>")
}

#[test]
fn a_dictionary_that_cannot_be_read_does_not_silence_the_others() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("a.damaged"), b"x").unwrap();
    sample("Whole")
        .write_to(folder.path().join("b.mdx"))
        .unwrap();
    let library =
        Library::open_with(folder.path(), &[&Damaged, &opendict_core::MdictFormat]).unwrap();
    assert_eq!(library.dictionaries().count(), 2);

    let answers = library.look_up("apple");

    let answered: Vec<_> = answers
        .entries
        .iter()
        .map(|e| &*e.dictionary_title)
        .collect();
    assert_eq!(answered, ["Whole"]);
    let failed: Vec<_> = answers
        .failures
        .iter()
        .map(|f| (&*f.dictionary_title, &*f.reason))
        .collect();
    assert_eq!(failed, [("a", "the file is damaged")]);
}

/// Makes `folder` unreadable until the guard is dropped.
struct Unreadable(PathBuf);

impl Unreadable {
    fn new(folder: PathBuf) -> Unreadable {
        #[cfg(windows)]
        {
            // The well-known SID of Everyone, so it works in every system language.
            let status = std::process::Command::new("icacls")
                .arg(&folder)
                .args(["/deny", "*S-1-1-0:(RD)"])
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o000)).unwrap();
        }
        Unreadable(folder)
    }
}

impl Drop for Unreadable {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("icacls")
                .arg(&self.0)
                .args(["/remove:d", "*S-1-1-0"])
                .stdout(std::process::Stdio::null())
                .status();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
        }
    }
}

/// `System Volume Information` in the root of a Windows drive is such a folder.
#[test]
fn a_subfolder_that_cannot_be_read_does_not_hide_the_rest_of_the_library_folder() {
    let folder = tempfile::tempdir().unwrap();
    sample("Whole")
        .write_to(folder.path().join("whole.mdx"))
        .unwrap();
    let locked = folder.path().join("locked");
    std::fs::create_dir(&locked).unwrap();
    let _guard = Unreadable::new(locked.clone());
    if std::fs::read_dir(&locked).is_ok() {
        return; // Running as a user whom permissions do not stop.
    }

    let library = Library::open(folder.path()).unwrap();

    let titles: Vec<_> = library.dictionaries().map(|d| d.title.clone()).collect();
    assert_eq!(titles, ["Whole"]);
    assert_eq!(library.folders()[0].unreadable, [locked]);
    assert_eq!(library.folders()[0].problem, None);
}

/// Puts a folder where `file` should be, so nothing can be written there.
fn obstruct(file: &Path) {
    let _ = std::fs::remove_file(file);
    std::fs::create_dir_all(file.join("in the way")).unwrap();
}

#[test]
fn a_change_that_cannot_be_saved_is_not_made() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    sample("Sample")
        .write_to(folder.path().join("sample.mdx"))
        .unwrap();

    let file = data.path().join("library.json");
    let mut library = Library::load(&file).unwrap();
    library.add_folder(folder.path()).unwrap();
    let id = library.dictionaries().next().unwrap().id.clone();
    obstruct(&file);
    assert!(library.set_enabled(&[id], false).is_err());
    assert!(library.dictionaries().next().unwrap().enabled);
    assert!(library.create_group("English").is_err());
    assert_eq!(library.groups().len(), 0);

    let file = data.path().join("history.json");
    let mut history = History::load(&file).unwrap();
    history.record("apple").unwrap();
    obstruct(&file);
    assert!(history.record("pear").is_err());
    assert_eq!(history.headwords(), ["apple"]);
    assert!(history.clear().is_err());
    assert_eq!(history.headwords(), ["apple"]);

    let file = data.path().join("preferences.json");
    let mut preferences = Preferences::load(&file).unwrap();
    obstruct(&file);
    let dark = AppearanceChange::Theme(Theme::Dark);
    assert!(preferences.change_appearance(dark).is_err());
    assert_eq!(preferences.appearance(), Appearance::default());
}

/// Entry HTML is untrusted and can be large: reading it takes time in proportion to its
/// length, whatever is in it.
#[test]
fn hostile_markup_is_read_in_linear_time() {
    let hostile = [
        "<style></style>".repeat(40_000),
        "<span class=phon>x".repeat(40_000),
        "<a href=\"&\">".repeat(40_000),
        "&".repeat(600_000),
        "<a href='".repeat(60_000),
        "<".repeat(600_000),
        "<link ".repeat(100_000),
        "<link x='".repeat(60_000),
    ];
    for html in hostile {
        let start = Instant::now();
        let _ = pronunciation("掛ける", &html);
        let _ = without_resource_hints(&html);
        let taken = start.elapsed();
        let shown: String = html.chars().take(20).collect();
        assert!(
            // An unoptimised build on a busy computer takes 4 s; reading each of these in
            // quadratic time took over a minute.
            taken < Duration::from_secs(15),
            "{shown}… ({} bytes) took {taken:?}",
            html.len()
        );
    }
}
