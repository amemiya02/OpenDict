//! The public interface of `opendict-core`: a Library read from one Library Folder.

use std::path::Path;

use opendict_core::Library;
use opendict_mdict_fixture::MdxBuilder;

fn sample_dictionary() -> MdxBuilder {
    MdxBuilder::new()
        .title("Sample English Dictionary")
        .entry("apple", "<p>a round fruit (sample)</p>")
        .entry("serendipity", "<p>a happy accident (sample)</p>")
}

fn put(folder: &Path, relative: &str, dictionary: &MdxBuilder) {
    let path = folder.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    dictionary.write_to(path).unwrap();
}

#[test]
fn returns_the_entry_for_an_exact_headword() {
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "english/sample.mdx", &sample_dictionary());

    let library = Library::open(folder.path()).unwrap();
    let entries = library.look_up("serendipity").entries;

    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].dictionary_title, "Sample English Dictionary");
    assert_eq!(entries[0].html, "<p>a happy accident (sample)</p>");
}

#[test]
fn finds_nothing_for_a_headword_no_dictionary_has() {
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "sample.mdx", &sample_dictionary());

    let library = Library::open(folder.path()).unwrap();

    assert_eq!(library.look_up("pear").entries, []);
}

#[test]
fn every_dictionary_with_the_headword_answers_in_library_order() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "b-second.mdx",
        &MdxBuilder::new()
            .title("Second")
            .entry("apple", "<p>second</p>"),
    );
    put(
        folder.path(),
        "a-first.mdx",
        &MdxBuilder::new()
            .title("First")
            .entry("apple", "<p>first</p>"),
    );
    put(
        folder.path(),
        "c-other.mdx",
        &MdxBuilder::new()
            .title("Other")
            .entry("pear", "<p>other</p>"),
    );

    let library = Library::open(folder.path()).unwrap();
    let entries = library.look_up("apple").entries;

    let answered: Vec<_> = entries
        .iter()
        .map(|e| (e.dictionary_title.as_str(), e.html.as_str()))
        .collect();
    assert_eq!(
        answered,
        [("First", "<p>first</p>"), ("Second", "<p>second</p>")]
    );
}

#[test]
fn follows_redirects_and_survives_a_redirect_cycle() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "sample.mdx",
        &MdxBuilder::new()
            .entry("colour", "<p>the property of reflecting light</p>")
            .link("color", "colour")
            .link("colr", "color")
            .link("ping", "pong")
            .link("pong", "ping"),
    );

    let library = Library::open(folder.path()).unwrap();

    assert_eq!(
        library.look_up("colr").entries[0].html,
        "<p>the property of reflecting light</p>"
    );
    assert_eq!(library.look_up("ping").entries, []);
}

#[test]
fn a_dictionary_that_fails_to_open_does_not_stop_the_others() {
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "good.mdx", &sample_dictionary());
    std::fs::write(folder.path().join("broken.mdx"), b"not a dictionary").unwrap();

    let library = Library::open(folder.path()).unwrap();

    assert_eq!(library.dictionaries().count(), 1);
    assert_eq!(library.failures().len(), 1);
    assert!(library.failures()[0].path.ends_with("broken.mdx"));
    assert_eq!(library.look_up("apple").entries.len(), 1);
}

#[test]
fn names_an_untitled_dictionary_after_its_file() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "pocket.mdx",
        &MdxBuilder::new().title("").entry("apple", "<p>a fruit</p>"),
    );

    let library = Library::open(folder.path()).unwrap();

    assert_eq!(
        library.look_up("apple").entries[0].dictionary_title,
        "pocket"
    );
}

#[test]
fn follows_a_redirect_chain_to_its_end() {
    let folder = tempfile::tempdir().unwrap();
    let mut dictionary = MdxBuilder::new().entry("end", "<p>the real Entry</p>");
    for hop in 1..=6 {
        let target = if hop == 1 {
            "end".to_owned()
        } else {
            format!("hop{}", hop - 1)
        };
        dictionary = dictionary.link(&format!("hop{hop}"), &target);
    }
    put(folder.path(), "sample.mdx", &dictionary);

    let library = Library::open(folder.path()).unwrap();

    assert_eq!(
        library.look_up("hop6").entries[0].html,
        "<p>the real Entry</p>"
    );
}

#[test]
fn gives_up_on_redirects_that_loop_or_lead_nowhere() {
    let folder = tempfile::tempdir().unwrap();
    let mut dictionary = MdxBuilder::new()
        .entry("apple", "<p>a fruit</p>")
        .link("self", "self")
        .link("into", "loop-a")
        .link("loop-a", "loop-b")
        .link("loop-b", "loop-a")
        .link("dangling", "nowhere");
    // A chain far longer than any real Dictionary uses, with no cycle in it.
    for hop in 1..=40 {
        dictionary = dictionary.link(&format!("long{hop}"), &format!("long{}", hop + 1));
    }
    dictionary = dictionary.link("long41", "apple");
    put(folder.path(), "sample.mdx", &dictionary);

    let library = Library::open(folder.path()).unwrap();

    for headword in ["self", "into", "loop-a", "dangling", "long1"] {
        assert_eq!(library.look_up(headword).entries, [], "{headword}");
    }
    assert_eq!(library.look_up("long41").entries[0].html, "<p>a fruit</p>");
}

#[test]
fn a_redirect_inside_one_dictionary_does_not_reach_another() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "a.mdx",
        &MdxBuilder::new().title("A").link("color", "colour"),
    );
    put(
        folder.path(),
        "b.mdx",
        &MdxBuilder::new()
            .title("B")
            .entry("colour", "<p>from B</p>"),
    );

    let library = Library::open(folder.path()).unwrap();

    let answered: Vec<_> = library
        .look_up("color")
        .entries
        .into_iter()
        .map(|e| e.dictionary_title)
        .collect();
    assert!(answered.is_empty(), "{answered:?}");
}

#[test]
fn an_entry_offers_its_first_audio() {
    let folder = tempfile::tempdir().unwrap();
    let offers = [
        (
            r#"<a href="entry://pear">pear</a> <a href="sound://uk/apple.mp3"><img src="uk.png"></a>
               <a href="sound://us/apple.mp3">US</a>"#,
            Some("uk/apple.mp3"),
        ),
        (
            r"<a class=us HREF='SOUND://us\apple.mp3'>US</a>",
            Some(r"us\apple.mp3"),
        ),
        ("<a href=sound://a&amp;b.spx>both</a>", Some("a&b.spx")),
        (
            r#"<p>href="sound://no.mp3" in prose</p><!-- <a href="sound://no.mp3"> -->"#,
            None,
        ),
        (r#"<a href="sound://">empty</a>"#, None),
    ];
    let dictionary = offers
        .iter()
        .enumerate()
        .fold(MdxBuilder::new(), |dictionary, (n, (html, _))| {
            dictionary.entry(&format!("word{n}"), html)
        });
    put(folder.path(), "sample.mdx", &dictionary);

    let library = Library::open(folder.path()).unwrap();

    for (n, (html, sound)) in offers.iter().enumerate() {
        let answers = library.look_up(&format!("word{n}"));
        assert_eq!(answers.entries[0].sound().as_deref(), *sound, "{html}");
    }
}
