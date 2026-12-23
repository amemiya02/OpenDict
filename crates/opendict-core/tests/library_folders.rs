//! The Library through the public interface of `opendict-core`: Library Folders the
//! reader adds and removes, the Dictionaries found in them, and what the Library keeps
//! about each Dictionary between starts.

use std::path::Path;

use opendict_core::Library;
use opendict_mdict_fixture::MdxBuilder;

fn dictionary(title: &str) -> MdxBuilder {
    MdxBuilder::new()
        .title(title)
        .entry("apple", &format!("<p>apple in {title} (sample)</p>"))
}

fn put(folder: &Path, relative: &str, dictionary: &MdxBuilder) {
    let path = folder.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    dictionary.write_to(path).unwrap();
}

fn titles(library: &Library) -> Vec<String> {
    library.dictionaries().map(|d| d.title.clone()).collect()
}

#[test]
fn a_new_library_is_empty() {
    let data = tempfile::tempdir().unwrap();

    let library = Library::load(&data.path().join("library.json")).unwrap();

    assert!(library.folders().is_empty());
    assert_eq!(library.dictionaries().count(), 0);
}

#[test]
fn every_dictionary_in_an_added_folder_and_its_subfolders_joins_the_library() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "top.mdx", &dictionary("Top"));
    put(folder.path(), "deep/er/nested.mdx", &dictionary("Nested"));

    let mut library = Library::load(&data.path().join("library.json")).unwrap();
    library.add_folder(folder.path()).unwrap();

    assert_eq!(titles(&library), ["Nested", "Top"]);
    assert_eq!(library.folders().len(), 1);
    assert_eq!(library.folders()[0].path, folder.path());
    assert_eq!(library.folders()[0].dictionary_count, 2);
}

#[test]
fn the_library_remembers_its_folders_between_starts() {
    let data = tempfile::tempdir().unwrap();
    let file = data.path().join("library.json");
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "one.mdx", &dictionary("One"));
    Library::load(&file)
        .unwrap()
        .add_folder(folder.path())
        .unwrap();

    let library = Library::load(&file).unwrap();

    assert_eq!(library.folders()[0].path, folder.path());
    assert_eq!(titles(&library), ["One"]);
}

#[test]
fn removing_a_folder_takes_its_dictionaries_out_of_the_library_and_leaves_the_files() {
    let data = tempfile::tempdir().unwrap();
    let file = data.path().join("library.json");
    let english = tempfile::tempdir().unwrap();
    let japanese = tempfile::tempdir().unwrap();
    put(english.path(), "en.mdx", &dictionary("English"));
    put(japanese.path(), "ja.mdx", &dictionary("Japanese"));
    let mut library = Library::load(&file).unwrap();
    library.add_folder(english.path()).unwrap();
    library.add_folder(japanese.path()).unwrap();

    library.remove_folder(english.path()).unwrap();

    assert_eq!(titles(&library), ["Japanese"]);
    assert_eq!(titles(&Library::load(&file).unwrap()), ["Japanese"]);
    assert!(english.path().join("en.mdx").is_file());
}

#[test]
fn a_folder_added_again_gets_its_dictionaries_back_as_the_reader_had_them() {
    let data = tempfile::tempdir().unwrap();
    let file = data.path().join("library.json");
    let (english, japanese) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    put(english.path(), "a.mdx", &dictionary("A"));
    put(english.path(), "b.mdx", &dictionary("B"));
    put(japanese.path(), "ja.mdx", &dictionary("J"));
    let mut library = Library::load(&file).unwrap();
    library.add_folder(english.path()).unwrap();
    library.add_folder(japanese.path()).unwrap();
    let id = |library: &Library, title: &str| {
        library
            .dictionaries()
            .find(|d| d.title == title)
            .unwrap()
            .id
            .clone()
    };
    let (a, b, j) = (id(&library, "A"), id(&library, "B"), id(&library, "J"));
    library.place(None, &b, Some(&a)).unwrap();
    library.place(None, &j, Some(&a)).unwrap();
    library
        .set_enabled(std::slice::from_ref(&a), false)
        .unwrap();
    let group = library.create_group("Exam").unwrap();
    library
        .set_in_group(&group, &[j.clone(), b.clone()], true)
        .unwrap();
    let before = (titles(&library), library.groups());
    assert_eq!(before.0, ["B", "J", "A"]);

    library.remove_folder(english.path()).unwrap();
    assert_eq!(titles(&library), ["J"]);
    // Also over a start in between.
    let mut library = Library::load(&file).unwrap();
    library.add_folder(english.path()).unwrap();

    assert_eq!((titles(&library), library.groups()), before);
    assert!(!library.dictionaries().find(|d| d.id == a).unwrap().enabled);
}

#[test]
fn a_rescan_finds_dictionaries_added_and_drops_dictionaries_removed_on_disk() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "old.mdx", &dictionary("Old"));
    let mut library = Library::load(&data.path().join("library.json")).unwrap();
    library.add_folder(folder.path()).unwrap();

    std::fs::remove_file(folder.path().join("old.mdx")).unwrap();
    put(folder.path(), "sub/new.mdx", &dictionary("New"));
    library.rescan().unwrap();

    assert_eq!(titles(&library), ["New"]);
}

#[test]
fn scanning_never_writes_to_a_library_folder() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "a/one.mdx", &dictionary("One"));
    std::fs::write(folder.path().join("a/one.mdd"), b"resources").unwrap();
    let before = snapshot(folder.path());

    let mut library = Library::load(&data.path().join("library.json")).unwrap();
    library.add_folder(folder.path()).unwrap();
    library.rescan().unwrap();
    let id = library.dictionaries().next().unwrap().id.clone();
    library
        .set_enabled(std::slice::from_ref(&id), false)
        .unwrap();
    library.remove_folder(folder.path()).unwrap();

    assert_eq!(snapshot(folder.path()), before);
}

/// Every file under `folder` with its bytes and modification time.
fn snapshot(folder: &Path) -> Vec<(std::path::PathBuf, Vec<u8>, std::time::SystemTime)> {
    let mut files = Vec::new();
    let mut pending = vec![folder.to_owned()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path);
            } else {
                let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
                files.push((path.clone(), std::fs::read(&path).unwrap(), modified));
            }
        }
    }
    files.sort();
    files
}

#[test]
fn overlapping_folders_list_each_dictionary_once() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "ja/one.mdx", &dictionary("One"));
    let mut library = Library::load(&data.path().join("library.json")).unwrap();

    library.add_folder(folder.path()).unwrap();
    library.add_folder(&folder.path().join("ja")).unwrap();

    assert_eq!(titles(&library), ["One"]);
    assert_eq!(library.folders()[1].dictionary_count, 1);
}

#[test]
fn a_folder_that_cannot_be_read_is_not_added() {
    let data = tempfile::tempdir().unwrap();
    let mut library = Library::load(&data.path().join("library.json")).unwrap();

    let result = library.add_folder(&data.path().join("no-such-folder"));

    assert!(result.is_err());
    assert!(library.folders().is_empty());
}

#[test]
fn a_library_folder_gone_missing_is_reported_and_the_others_still_answer() {
    let data = tempfile::tempdir().unwrap();
    let file = data.path().join("library.json");
    let kept = tempfile::tempdir().unwrap();
    let gone = tempfile::tempdir().unwrap();
    put(kept.path(), "kept.mdx", &dictionary("Kept"));
    put(gone.path(), "gone.mdx", &dictionary("Gone"));
    let mut library = Library::load(&file).unwrap();
    library.add_folder(gone.path()).unwrap();
    library.add_folder(kept.path()).unwrap();
    let gone_path = gone.path().to_owned();
    drop(gone);

    let library = Library::load(&file).unwrap();

    assert_eq!(library.folders()[0].path, gone_path);
    assert!(library.folders()[0].problem.is_some());
    assert_eq!(library.folders()[1].problem, None);
    assert_eq!(titles(&library), ["Kept"]);
}

#[test]
fn a_scan_runs_apart_from_the_library_and_is_put_in_place_after() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "old.mdx", &dictionary("Old"));
    let mut library = Library::load(&data.path().join("library.json")).unwrap();
    library.add_folder(folder.path()).unwrap();
    put(folder.path(), "new.mdx", &dictionary("New"));

    let scan = library.scan();
    let scanned = std::thread::spawn(move || scan.run()).join().unwrap();
    assert_eq!(
        titles(&library),
        ["Old"],
        "nothing changes until it is put in place"
    );

    assert!(library.finish_scan(scanned).unwrap());
    assert_eq!(titles(&library), ["Old", "New"]);
}

#[test]
fn a_scan_made_before_the_library_changed_is_not_put_in_place() {
    let data = tempfile::tempdir().unwrap();
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    put(first.path(), "first.mdx", &dictionary("First"));
    put(second.path(), "second.mdx", &dictionary("Second"));
    let mut library = Library::load(&data.path().join("library.json")).unwrap();
    library.add_folder(first.path()).unwrap();

    let stale = library.scan().run();
    library.add_folder(second.path()).unwrap();

    assert!(!library.finish_scan(stale).unwrap());
    assert_eq!(titles(&library), ["First", "Second"]);
    assert_eq!(library.folders().len(), 2);
}

/// The reader deletes a Group while a folder is still being scanned, and takes that back
/// once the scan is done.
#[test]
fn undo_takes_back_what_the_reader_did_and_leaves_what_a_scan_found() {
    let data = tempfile::tempdir().unwrap();
    let file = data.path().join("library.json");
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "one.mdx", &dictionary("One"));
    let mut library = Library::load(&file).unwrap();
    library.add_folder(folder.path()).unwrap();
    library.create_group("English").unwrap();
    let group = library.groups()[0].id.clone();

    put(folder.path(), "two.mdx", &dictionary("Two"));
    let scan = library.scan();
    library.delete_group(&group).unwrap();
    assert!(library.finish_scan(scan.run()).unwrap());
    library.undo().unwrap();

    for library in [&library, &Library::load(&file).unwrap()] {
        assert_eq!(library.groups()[0].name, "English");
        assert_eq!(library.folders().len(), 1);
        assert_eq!(titles(library), ["One", "Two"]);
    }
}
