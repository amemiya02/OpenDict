//! Per-Dictionary preferences, kept in a file the core owns.

use opendict_core::{Appearance, AppearanceChange, Language, Preferences, Theme};

fn show_all_as_authored(preferences: &mut Preferences, all_as_authored: bool) {
    preferences
        .change_appearance(AppearanceChange::AllAsAuthored(all_as_authored))
        .unwrap();
}

#[test]
fn dictionaries_have_no_network_access_by_default() {
    let folder = tempfile::tempdir().unwrap();

    let preferences = Preferences::load(&folder.path().join("preferences.json")).unwrap();

    assert!(!preferences.allows_network("english/sample.mdx"));
}

#[test]
fn allowing_network_access_is_remembered_for_that_dictionary_only() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");

    let mut preferences = Preferences::load(&file).unwrap();
    preferences
        .set_allows_network("english/sample.mdx", true)
        .unwrap();

    let reloaded = Preferences::load(&file).unwrap();
    assert!(reloaded.allows_network("english/sample.mdx"));
    assert!(!reloaded.allows_network("japanese/sample.mdx"));
}

#[test]
fn network_access_can_be_withdrawn() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("data").join("preferences.json");

    let mut preferences = Preferences::load(&file).unwrap();
    preferences.set_allows_network("sample.mdx", true).unwrap();
    preferences.set_allows_network("sample.mdx", false).unwrap();

    assert!(
        !Preferences::load(&file)
            .unwrap()
            .allows_network("sample.mdx")
    );
}

#[test]
fn how_the_page_reads_starts_at_the_defaults_and_is_remembered() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");
    let mut preferences = Preferences::load(&file).unwrap();
    assert_eq!(
        preferences.appearance(),
        Appearance {
            theme: Theme::System,
            all_as_authored: false,
            text_size: 16,
            zoom: 100,
            language: None,
        }
    );

    for change in [
        AppearanceChange::Theme(Theme::Dark),
        AppearanceChange::AllAsAuthored(true),
        AppearanceChange::TextSize(20),
        AppearanceChange::Zoom(125),
        AppearanceChange::Language(Some(Language::Ja)),
    ] {
        preferences.change_appearance(change).unwrap();
    }

    let chosen = Appearance {
        theme: Theme::Dark,
        all_as_authored: true,
        text_size: 20,
        zoom: 125,
        language: Some(Language::Ja),
    };
    assert_eq!(preferences.appearance(), chosen);
    assert_eq!(Preferences::load(&file).unwrap().appearance(), chosen);
}

#[test]
fn text_size_and_page_zoom_stay_within_readable_limits() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");
    let mut preferences = Preferences::load(&file).unwrap();
    for (asked, given) in [((2, 5), (10, 50)), ((400, 1000), (32, 200))] {
        for change in [
            AppearanceChange::TextSize(asked.0),
            AppearanceChange::Zoom(asked.1),
        ] {
            preferences.change_appearance(change).unwrap();
        }
        let set = preferences.appearance();
        assert_eq!((set.text_size, set.zoom), given);
    }
    // Nor does a hand-edited file make the page unreadable.
    std::fs::write(&file, r#"{ "textSize": 1, "zoom": 5000 }"#).unwrap();
    let appearance = Preferences::load(&file).unwrap().appearance();
    assert_eq!((appearance.text_size, appearance.zoom), (10, 200));
}

/// The file as OpenDict 0.1 wrote it.
#[test]
fn preferences_from_earlier_versions_are_kept() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");
    let written = r#"{
      "dictionaries": { "a": { "allowNetwork": true }, "b": { "allowNetwork": false, "asAuthored": true } },
      "theme": "dark", "allAsAuthored": false, "textSize": 18, "zoom": 110, "language": "zh-CN"
    }"#;
    std::fs::write(&file, written).unwrap();

    let preferences = Preferences::load(&file).unwrap();

    assert_eq!(preferences.set_aside(), None);
    assert!(preferences.allows_network("a") && !preferences.allows_network("b"));
    assert!(!preferences.as_authored("a") && preferences.as_authored("b"));
    let appearance = preferences.appearance();
    assert_eq!(appearance.theme, Theme::Dark);
    assert_eq!((appearance.text_size, appearance.zoom), (18, 110));
    assert_eq!(appearance.language, Some(Language::ZhCn));
}

#[test]
fn entries_are_recoloured_in_the_dark_theme_unless_shown_as_authored() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");

    let mut preferences = Preferences::load(&file).unwrap();
    assert!(!preferences.as_authored("maps.mdx"));
    preferences.set_as_authored("maps.mdx", true).unwrap();

    let reloaded = Preferences::load(&file).unwrap();
    assert!(reloaded.as_authored("maps.mdx"));
    assert!(!reloaded.as_authored("english.mdx"));
}

#[test]
fn every_dictionary_can_be_shown_as_authored_at_once_including_ones_added_later() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");

    let mut preferences = Preferences::load(&file).unwrap();
    show_all_as_authored(&mut preferences, true);

    let mut reloaded = Preferences::load(&file).unwrap();
    assert!(reloaded.appearance().all_as_authored);
    assert!(reloaded.as_authored("added-later.mdx"));

    // One Dictionary can still be recoloured on its own.
    reloaded.set_as_authored("maps.mdx", false).unwrap();
    assert!(!reloaded.as_authored("maps.mdx"));
    assert!(reloaded.as_authored("english.mdx"));
}

#[test]
fn the_global_switch_overrides_earlier_choices_for_single_dictionaries() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");

    let mut preferences = Preferences::load(&file).unwrap();
    preferences.set_as_authored("maps.mdx", true).unwrap();
    show_all_as_authored(&mut preferences, true);
    show_all_as_authored(&mut preferences, false);

    assert!(!Preferences::load(&file).unwrap().as_authored("maps.mdx"));
}

#[test]
fn reading_preferences_and_network_access_live_side_by_side() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");

    let mut preferences = Preferences::load(&file).unwrap();
    preferences.set_allows_network("maps.mdx", true).unwrap();
    preferences.set_as_authored("maps.mdx", true).unwrap();
    preferences.set_allows_network("maps.mdx", false).unwrap();

    let reloaded = Preferences::load(&file).unwrap();
    assert!(reloaded.as_authored("maps.mdx"));
    assert!(!reloaded.allows_network("maps.mdx"));
}

#[test]
fn a_language_the_app_does_not_have_falls_back_to_the_system() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("preferences.json");
    std::fs::write(&file, r#"{ "theme": "dark", "language": "fr" }"#).unwrap();

    let appearance = Preferences::load(&file).unwrap().appearance();

    assert_eq!(appearance.language, None);
    assert_eq!(appearance.theme, Theme::Dark);
}
