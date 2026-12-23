//! Enabling, disabling and reordering Dictionaries, and how that shapes Lookup.

use std::path::Path;

use opendict_core::Library;
use opendict_mdict_fixture::MdxBuilder;

fn put(folder: &Path, relative: &str, title: &str) {
    MdxBuilder::new()
        .title(title)
        .entry("apple", &format!("<p>apple in {title} (sample)</p>"))
        .write_to(folder.join(relative))
        .unwrap();
}

/// A Library of three Dictionaries, A, B and C, all having "apple", indexed.
fn abc(data: &Path, folder: &Path) -> Library {
    put(folder, "a.mdx", "A");
    put(folder, "b.mdx", "B");
    put(folder, "c.mdx", "C");
    let mut library = Library::load(&data.join("library.json")).unwrap();
    library.add_folder(folder).unwrap();
    library.build_indexes();
    library
}

fn id_of(library: &Library, title: &str) -> String {
    library
        .dictionaries()
        .find(|d| d.title == title)
        .unwrap()
        .id
        .clone()
}

fn titles(library: &Library) -> Vec<String> {
    library.dictionaries().map(|d| d.title.clone()).collect()
}

fn answering(library: &Library) -> Vec<String> {
    library
        .look_up("apple")
        .entries
        .into_iter()
        .map(|entry| entry.dictionary_title)
        .collect()
}

#[test]
fn a_disabled_dictionary_stays_in_the_library_but_does_not_answer() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());

    let b = id_of(&library, "B");
    library
        .set_enabled(std::slice::from_ref(&b), false)
        .unwrap();

    assert_eq!(titles(&library), ["A", "B", "C"]);
    assert!(!library.dictionaries().nth(1).unwrap().enabled);
    assert_eq!(answering(&library), ["A", "C"]);
}

#[test]
fn enabled_state_is_remembered_between_starts() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());
    let b = id_of(&library, "B");
    library
        .set_enabled(std::slice::from_ref(&b), false)
        .unwrap();
    library.set_enabled(std::slice::from_ref(&b), true).unwrap();
    let c = id_of(&library, "C");
    library
        .set_enabled(std::slice::from_ref(&c), false)
        .unwrap();
    drop(library);

    let library = Library::load(&data.path().join("library.json")).unwrap();

    assert_eq!(answering(&library), ["A", "B"]);
}

#[test]
fn moving_a_dictionary_changes_the_order_dictionaries_answer_in() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());

    let [a, b, c] = ["A", "B", "C"].map(|title| id_of(&library, title));
    library.place(None, &c, Some(&a)).unwrap();
    assert_eq!(answering(&library), ["C", "A", "B"]);
    library.place(None, &a, None).unwrap();
    assert_eq!(answering(&library), ["C", "B", "A"]);
    library.place(None, &c, Some(&a)).unwrap();
    assert_eq!(answering(&library), ["B", "C", "A"]);
    library.place(None, &b, Some(&b)).unwrap();
    assert_eq!(answering(&library), ["B", "C", "A"]);
    assert_eq!(titles(&library), ["B", "C", "A"]);
}

#[test]
fn a_dictionary_on_a_missing_drive_keeps_its_place() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());
    let away = folder.path().join("b.away");

    std::fs::rename(folder.path().join("b.mdx"), &away).unwrap();
    library.rescan().unwrap();
    assert_eq!(titles(&library), ["A", "C"]);
    put(folder.path(), "0-first-by-name.mdx", "Newcomer");
    library.rescan().unwrap();
    std::fs::rename(&away, folder.path().join("b.mdx")).unwrap();
    library.rescan().unwrap();

    assert_eq!(titles(&library), ["A", "B", "C", "Newcomer"]);
}

#[test]
fn several_dictionaries_are_disabled_at_once_and_the_last_change_can_be_undone() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());
    let ids = ["A", "C"].map(|title| id_of(&library, title));

    library.set_enabled(&ids, false).unwrap();
    assert_eq!(answering(&library), ["B"]);
    library.undo().unwrap();
    assert_eq!(answering(&library), ["A", "B", "C"]);
    drop(library);

    let library = Library::load(&data.path().join("library.json")).unwrap();
    assert_eq!(answering(&library), ["A", "B", "C"], "the undo is kept");
}

#[test]
fn library_order_is_remembered_and_newcomers_join_at_the_end() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());
    let c = id_of(&library, "C");
    library
        .place(None, &c, Some(&id_of(&library, "A")))
        .unwrap();
    drop(library);

    put(folder.path(), "0-first-by-name.mdx", "Newcomer");
    let library = Library::load(&data.path().join("library.json")).unwrap();

    assert_eq!(titles(&library), ["C", "A", "B", "Newcomer"]);
}

#[test]
fn an_unknown_key_is_an_error() {
    let data = tempfile::tempdir().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let mut library = abc(data.path(), folder.path());

    assert!(
        library
            .set_enabled(&["no-such-key".to_owned()], false)
            .is_err()
    );
    assert!(library.place(None, "no-such-key", None).is_err());
}
