//! The public interface of `opendict-core`: the headword column's suggestions.

use std::path::Path;

use opendict_core::{Library, Suggestion};
use opendict_mdict_fixture::MdxBuilder;

fn put(folder: &Path, relative: &str, dictionary: &MdxBuilder) {
    dictionary.write_to(folder.join(relative)).unwrap();
}

fn dictionary(title: &str, headwords: &[&str]) -> MdxBuilder {
    headwords
        .iter()
        .fold(MdxBuilder::new().title(title), |builder, headword| {
            builder.entry(headword, &format!("<p>{headword} ({title})</p>"))
        })
}

fn headwords(items: &[Suggestion]) -> Vec<&str> {
    items.iter().map(|item| item.headword.as_str()).collect()
}

#[test]
fn prefix_matches_come_first_and_the_column_continues_through_the_index() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "sample.mdx",
        &dictionary(
            "Sample",
            &["sequel", "apple", "serene", "serendipity", "shadow", "sea"],
        ),
    );
    let library = Library::open(folder.path()).unwrap();

    let suggestions = library.suggest("ser", 10);

    assert_eq!(
        headwords(&suggestions.items),
        ["serendipity", "serene", "shadow"]
    );
    assert!(!suggestions.miss && !suggestions.browse && !suggestions.near);
    assert_eq!(suggestions.lemma, None);
}

#[test]
fn each_suggestion_counts_the_dictionaries_that_file_it() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "a.mdx",
        &dictionary("A", &["run", "runner", "rune"]),
    );
    put(folder.path(), "b.mdx", &dictionary("B", &["run", "rung"]));
    put(folder.path(), "c.mdx", &dictionary("C", &["run", "runner"]));
    let library = Library::open(folder.path()).unwrap();

    let suggestions = library.suggest("run", 10);

    let counted: Vec<(&str, usize)> = suggestions
        .items
        .iter()
        .map(|item| (item.headword.as_str(), item.count))
        .collect();
    assert_eq!(
        counted,
        [("run", 3), ("rune", 1), ("rung", 1), ("runner", 2)]
    );
}

#[test]
fn a_disabled_dictionary_neither_suggests_nor_counts() {
    let folder = tempfile::tempdir().unwrap();
    put(folder.path(), "a.mdx", &dictionary("A", &["run"]));
    put(folder.path(), "b.mdx", &dictionary("B", &["run", "rung"]));
    let mut library = Library::open(folder.path()).unwrap();
    let b = library
        .dictionaries()
        .find(|d| d.title == "B")
        .unwrap()
        .id
        .clone();

    library
        .set_enabled(std::slice::from_ref(&b), false)
        .unwrap();
    let suggestions = library.suggest("ru", 10);

    assert_eq!(headwords(&suggestions.items), ["run"]);
    assert_eq!(suggestions.items[0].count, 1);
}

#[test]
fn letter_case_does_not_separate_headwords_in_index_order() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "sample.mdx",
        &dictionary("Sample", &["banana", "Apple", "apricot", "Avocado"]),
    );
    let library = Library::open(folder.path()).unwrap();

    let suggestions = library.suggest("a", 10);

    assert_eq!(
        headwords(&suggestions.items),
        ["Apple", "apricot", "Avocado", "banana"]
    );
    assert_eq!(headwords(&library.suggest("AP", 1).items), ["Apple"]);
}

/// Enter chooses the first suggestion, and a Lookup finds only the spelling it is given.
#[test]
fn the_spelling_typed_comes_before_the_others_that_share_its_place_in_the_index() {
    let folder = tempfile::tempdir().unwrap();
    let words = [
        "March",
        "march",
        "marching",
        "てれび",
        "テレビ",
        "resume",
        "résumé",
    ];
    put(folder.path(), "a.mdx", &dictionary("A", &words));
    put(
        folder.path(),
        "b.mdx",
        &dictionary("B", &["march", "テレビ"]),
    );
    let library = Library::open(folder.path()).unwrap();

    for (typed, others) in [
        ("march", vec!["March", "marching"]),
        ("March", vec!["march", "marching"]),
        ("テレビ", vec!["てれび"]),
        ("てれび", vec!["テレビ"]),
        ("résumé", vec!["resume"]),
        ("resume", vec!["résumé"]),
    ] {
        let suggestions = library.suggest(typed, 10);
        let expected: Vec<&str> = std::iter::once(typed).chain(others).collect();
        assert_eq!(headwords(&suggestions.items)[..expected.len()], expected);
        assert_eq!(headwords(&library.suggest(typed, 1).items), [typed]);
        assert!(
            !library
                .look_up(&suggestions.items[0].headword)
                .entries
                .is_empty()
        );
    }
    let counts = library.suggest("march", 3).items;
    assert_eq!(
        counts.iter().map(|item| item.count).collect::<Vec<_>>(),
        [2, 1, 1]
    );
    // An inflected form is of the word as it is usually spelled.
    let inflected = library.suggest("marches", 3);
    assert_eq!(headwords(&inflected.items)[0], "march");
    assert_eq!(inflected.lemma.unwrap().to, "march");
    // No Dictionary spells it so: index order.
    assert_eq!(
        headwords(&library.suggest("MARCH", 2).items),
        ["March", "march"]
    );
}

#[test]
fn an_empty_query_browses_the_index_from_its_start() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "sample.mdx",
        &dictionary("Sample", &["cherry", "apple", "banana"]),
    );
    let library = Library::open(folder.path()).unwrap();

    let suggestions = library.suggest("  ", 10);

    assert!(suggestions.browse && !suggestions.miss);
    assert_eq!(headwords(&suggestions.items), ["apple", "banana", "cherry"]);
}

#[test]
fn a_miss_offers_the_headwords_after_where_the_query_would_stand() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "sample.mdx",
        &dictionary("Sample", &["apple", "banana", "cherry"]),
    );
    let library = Library::open(folder.path()).unwrap();

    let between = library.suggest("bz", 10);
    let beyond = library.suggest("zebra", 10);

    assert!(between.miss && !between.browse);
    assert_eq!(headwords(&between.items), ["cherry"]);
    assert!(beyond.miss);
    assert_eq!(beyond.items, []);
}

#[test]
fn the_column_stops_at_the_limit_and_continues_after_its_last_headword() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "a.mdx",
        &dictionary("A", &["a1", "a2", "a3", "a5"]),
    );
    put(
        folder.path(),
        "b.mdx",
        &dictionary("B", &["a2", "a4", "a6"]),
    );
    let library = Library::open(folder.path()).unwrap();

    let first = library.suggest("a", 3);
    let next = library.suggest_after("", "a3", 2);
    let rest = library.suggest_after("", "a5", 10);

    assert_eq!(headwords(&first.items), ["a1", "a2", "a3"]);
    assert_eq!(first.items[1].count, 2);
    assert_eq!(headwords(&next), ["a4", "a5"]);
    assert_eq!(headwords(&rest), ["a6"]);
    assert_eq!(library.suggest_after("", "a6", 10), []);
}

#[test]
fn a_headword_filed_twice_in_one_dictionary_counts_once() {
    let folder = tempfile::tempdir().unwrap();
    put(
        folder.path(),
        "sample.mdx",
        &MdxBuilder::new()
            .entry("bank", "<p>a river's edge</p>")
            .entry("bank", "<p>a place for money</p>"),
    );
    let library = Library::open(folder.path()).unwrap();

    let suggestions = library.suggest("bank", 10);

    assert_eq!(headwords(&suggestions.items), ["bank"]);
    assert_eq!(suggestions.items[0].count, 1);
}
