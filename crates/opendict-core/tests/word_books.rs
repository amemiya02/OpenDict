//! Word Books: named lists of saved Headwords, kept in a file the core owns, and exported
//! to CSV or TSV for Anki.

use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use opendict_core::{ExportFormat, SavedFrom, WordBook, WordBookId, WordBooks};

/// 2026-11-17T09:30:00Z
fn morning() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(1_794_907_800)
}

fn english() -> SavedFrom {
    SavedFrom {
        dictionary_id: "0123456789abcdef".to_owned(),
        dictionary_title: "Sample English Dictionary".to_owned(),
    }
}

fn file(folder: &tempfile::TempDir) -> PathBuf {
    folder.path().join("word-books.json")
}

fn headwords(book: &WordBook) -> Vec<&str> {
    book.words.iter().map(|w| w.headword.as_str()).collect()
}

#[test]
fn a_saved_word_remembers_its_dictionary_and_when_it_was_saved() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Reading").unwrap();

    books
        .save("serendipity", english(), "Unused", morning())
        .unwrap();

    let reloaded = WordBooks::load(&file(&folder)).unwrap();
    let word = &reloaded.book(book).unwrap().words[0];
    assert_eq!(word.headword, "serendipity");
    assert_eq!(word.saved_from, english());
    assert_eq!(word.added, morning());
    assert_eq!(word.note, None);
    assert_eq!(headwords(reloaded.current().unwrap()), ["serendipity"]);
}

#[test]
fn a_word_that_is_already_there_stays_as_it_is_when_saved_again() {
    let folder = tempfile::tempdir().unwrap();
    let (mut books, book) = reading_list(&folder);
    let before = books.books().to_vec();

    books
        .save("banter", japanese(), "Unused", SystemTime::now())
        .unwrap();

    assert_eq!(books.books(), before);
    assert!(books.book(book).unwrap().words[0].note.is_some());
}

/// A file from a computer whose clock was wrong, or edited by hand: OpenDict 0.1 did not
/// start with it.
#[test]
fn a_time_no_system_can_hold_does_not_stop_the_app() {
    let folder = tempfile::tempdir().unwrap();
    let words = r#"[{ "headword": "apple", "savedFrom": { "dictionaryId": "a", "dictionaryTitle": "A" }, "note": null, "added": 18446744073709551615 }]"#;
    let written = format!(
        r#"{{ "books": [{{ "id": 1, "name": "One", "words": {words} }}], "nextId": 2, "current": 1 }}"#
    );
    std::fs::write(file(&folder), &written).unwrap();

    let books = WordBooks::load(&file(&folder)).unwrap();

    // Some systems do hold it; the others keep the file for a repair by hand.
    if books.books().is_empty() {
        let aside = std::fs::read_to_string(books.set_aside().unwrap()).unwrap();
        assert_eq!(aside, written);
    }
}

#[test]
fn the_reader_chooses_which_of_several_word_books_to_add_to() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let novel = books.create("The Remains of the Day").unwrap();
    let paper = books.create("Paper reading").unwrap();
    assert_eq!(
        books.current().unwrap().id,
        paper,
        "a new Word Book is chosen"
    );

    books.choose(novel).unwrap();
    books
        .save("banter", english(), "Unused", morning())
        .unwrap();

    let reloaded = WordBooks::load(&file(&folder)).unwrap();
    assert_eq!(reloaded.current().unwrap().name, "The Remains of the Day");
    let names: Vec<&str> = reloaded.books().iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, ["The Remains of the Day", "Paper reading"]);
    assert_eq!(headwords(reloaded.book(novel).unwrap()), ["banter"]);
    assert!(reloaded.book(paper).unwrap().words.is_empty());
}

/// A file edited by hand, or merged by a sync client.
#[test]
fn a_chosen_word_book_that_is_not_there_does_not_stop_words_from_being_saved() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(
        file(&folder),
        r#"{ "books": [{ "id": 1, "name": "One", "words": [] }], "nextId": 8, "current": 7 }"#,
    )
    .unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    assert_eq!(books.current(), None);

    books
        .save("apple", english(), "Word Book", morning())
        .unwrap();

    assert_eq!(books.current().unwrap().name, "Word Book");
    assert_eq!(headwords(books.current().unwrap()), ["apple"]);
}

#[test]
fn the_same_word_can_be_in_two_word_books() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let first = books.create("One").unwrap();
    let second = books.create("Two").unwrap();

    for book in [first, second] {
        books.choose(book).unwrap();
        books.save("apple", english(), "Unused", morning()).unwrap();
    }

    assert_eq!(headwords(books.book(first).unwrap()), ["apple"]);
    assert_eq!(headwords(books.book(second).unwrap()), ["apple"]);
}

#[test]
fn a_saved_word_can_carry_a_note_or_example_sentence() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Reading").unwrap();
    books
        .save("banter", english(), "Unused", morning())
        .unwrap();

    books
        .set_note(book, "banter", "  “Some banter at breakfast,” p. 12  ")
        .unwrap();

    let reloaded = WordBooks::load(&file(&folder)).unwrap();
    assert_eq!(
        reloaded.book(book).unwrap().words[0].note.as_deref(),
        Some("  “Some banter at breakfast,” p. 12  "),
        "as it was typed: the reader may still be at it"
    );

    books.set_note(book, "banter", "   ").unwrap();
    assert_eq!(
        books.book(book).unwrap().words[0].note,
        None,
        "a blank note is no note"
    );
}

#[test]
fn a_note_needs_the_word_to_be_in_the_word_book() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Reading").unwrap();

    assert!(books.set_note(book, "banter", "a note").is_err());
}

#[test]
fn words_can_be_removed() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Reading").unwrap();
    books.save("apple", english(), "Unused", morning()).unwrap();
    books
        .save("banter", english(), "Unused", morning())
        .unwrap();

    books.remove(book, "apple").unwrap();

    let reloaded = WordBooks::load(&file(&folder)).unwrap();
    assert_eq!(headwords(reloaded.book(book).unwrap()), ["banter"]);
}

#[test]
fn word_books_can_be_renamed() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Reading").unwrap();

    books.rename(book, " Middlemarch ").unwrap();

    assert_eq!(
        WordBooks::load(&file(&folder))
            .unwrap()
            .book(book)
            .unwrap()
            .name,
        "Middlemarch"
    );
    assert!(
        books.rename(book, "  ").is_err(),
        "a Word Book needs a name"
    );
    assert!(books.create("").is_err());
}

#[test]
fn deleting_the_chosen_word_book_chooses_another() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let first = books.create("One").unwrap();
    let second = books.create("Two").unwrap();
    books.save("apple", english(), "Unused", morning()).unwrap();

    books.delete(second).unwrap();

    let reloaded = WordBooks::load(&file(&folder)).unwrap();
    assert!(reloaded.book(second).is_none());
    assert_eq!(reloaded.current().unwrap().id, first);

    books.delete(first).unwrap();
    assert!(books.books().is_empty() && books.current().is_none());
    let third = books.create("Three").unwrap();
    assert_ne!(third, first, "ids are not reused");
    assert_ne!(third, second);
}

#[test]
fn an_unknown_word_book_is_an_error() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("One").unwrap();
    books.delete(book).unwrap();

    assert!(books.remove(book, "apple").is_err());
    assert!(books.choose(book).is_err());
    assert!(books.rename(book, "Two").is_err());
    assert!(books.delete(book).is_err());
}

#[test]
fn there_are_no_word_books_until_the_reader_makes_one() {
    let folder = tempfile::tempdir().unwrap();

    let books = WordBooks::load(&file(&folder)).unwrap();

    assert!(books.books().is_empty());
    assert!(books.current().is_none());
    assert!(
        !file(&folder).exists(),
        "nothing is written until something changes"
    );
}

fn japanese() -> SavedFrom {
    SavedFrom {
        dictionary_id: "fedcba9876543210".to_owned(),
        dictionary_title: "サンプル国語辞典".to_owned(),
    }
}

/// A Word Book with a plain word, then (newer) one whose note needs quoting.
fn reading_list(folder: &tempfile::TempDir) -> (WordBooks, WordBookId) {
    let mut books = WordBooks::load(&file(folder)).unwrap();
    let book = books.create("Reading").unwrap();
    books
        .save("食べる", japanese(), "Unused", morning())
        .unwrap();
    let later = morning() + Duration::from_secs(90);
    books.save("banter", english(), "Unused", later).unwrap();
    books
        .set_note(
            book,
            "banter",
            "\"Some banter,\" he said,\tat breakfast\np. 12",
        )
        .unwrap();
    (books, book)
}

#[test]
fn a_word_book_exports_to_csv_with_a_header_row() {
    let folder = tempfile::tempdir().unwrap();
    let (books, book) = reading_list(&folder);
    let exported = folder.path().join("Reading.csv");

    books.export(book, &exported, ExportFormat::Csv).unwrap();

    assert_eq!(
        std::fs::read_to_string(&exported).unwrap(),
        concat!(
            "\u{feff}Headword,Note,Dictionary,Added\n",
            "banter,\"\"\"Some banter,\"\" he said,\tat breakfast\np. 12\",Sample English Dictionary,2026-11-17T09:31:30Z\n",
            "食べる,,サンプル国語辞典,2026-11-17T09:30:00Z\n",
        )
    );
}

#[test]
fn a_word_book_exports_to_tsv_with_a_header_row() {
    let folder = tempfile::tempdir().unwrap();
    let (books, book) = reading_list(&folder);
    let exported = folder.path().join("Reading.tsv");

    books.export(book, &exported, ExportFormat::Tsv).unwrap();

    assert_eq!(
        std::fs::read_to_string(&exported).unwrap(),
        concat!(
            "\u{feff}Headword\tNote\tDictionary\tAdded\n",
            "banter\t\"\"\"Some banter,\"\" he said,\tat breakfast\np. 12\"\tSample English Dictionary\t2026-11-17T09:31:30Z\n",
            "食べる\t\tサンプル国語辞典\t2026-11-17T09:30:00Z\n",
        )
    );
}

#[test]
fn an_empty_word_book_exports_its_header_row() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Empty").unwrap();
    let exported = folder.path().join("Empty.csv");
    // The reader's own files are left as they are, whatever they are called.
    let neighbour = folder.path().join("Empty.csv.partial");
    std::fs::write(&neighbour, "mine").unwrap();

    books.export(book, &exported, ExportFormat::Csv).unwrap();

    assert_eq!(
        std::fs::read_to_string(&exported).unwrap(),
        "\u{feff}Headword,Note,Dictionary,Added\n"
    );
    assert_eq!(std::fs::read_to_string(&neighbour).unwrap(), "mine");
}

#[test]
fn exported_times_are_calendar_dates_in_utc() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();
    let book = books.create("Dates").unwrap();
    let at = |seconds| SystemTime::UNIX_EPOCH + Duration::from_secs(seconds);
    books
        .save("leap", english(), "Unused", at(1_835_481_599))
        .unwrap();
    books
        .save("millennium", english(), "Unused", at(946_684_800))
        .unwrap();
    let exported = folder.path().join("Dates.tsv");

    books.export(book, &exported, ExportFormat::Tsv).unwrap();

    let text = std::fs::read_to_string(&exported).unwrap();
    let added: Vec<&str> = text
        .lines()
        .skip(1)
        .map(|line| line.rsplit('\t').next().unwrap())
        .collect();
    assert_eq!(added, ["2000-01-01T00:00:00Z", "2028-02-29T23:59:59Z"]);
}

#[test]
fn the_first_word_saved_makes_a_word_book_for_it() {
    let folder = tempfile::tempdir().unwrap();
    let mut books = WordBooks::load(&file(&folder)).unwrap();

    books
        .save("apple", english(), "My words", morning())
        .unwrap();

    let book = books.current().unwrap();
    assert_eq!(book.name, "My words");
    assert_eq!(book.words[0].headword, "apple");
}

#[test]
fn a_deleted_word_book_comes_back_whole_when_the_deletion_is_undone() {
    let folder = tempfile::tempdir().unwrap();
    let (mut books, book) = reading_list(&folder);
    let before = books.books().to_vec();

    books.delete(book).unwrap();
    assert!(books.books().is_empty());
    books.undo().unwrap();

    let books = WordBooks::load(&file(&folder)).unwrap();
    assert_eq!(books.books(), before);
    assert_eq!(books.current().map(|book| book.id), Some(book));
}
