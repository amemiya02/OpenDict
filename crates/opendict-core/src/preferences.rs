use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::json_file::JsonFile;

/// The reader's preferences: how the page reads, and choices for single Dictionaries.
/// Every change is written straight away.
#[derive(Debug, Clone)]
pub struct Preferences {
    kept: JsonFile<Kept>,
}

/// How the page reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Appearance {
    pub theme: Theme,
    /// In the dark theme, every Dictionary shows as authored, on its own white page,
    /// unless the reader chose otherwise for it. If not, every one is recoloured.
    pub all_as_authored: bool,
    /// The base text size of Entries, in CSS pixels: the size of text a Dictionary does
    /// not size itself.
    pub text_size: u32,
    /// Page zoom, in percent.
    pub zoom: u32,
    /// The interface language the reader chose; `None` follows the system language.
    #[serde(
        deserialize_with = "known_language",
        skip_serializing_if = "Option::is_none"
    )]
    pub language: Option<Language>,
}

/// The interface's colour theme.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    /// Light or dark as the operating system is.
    #[default]
    System,
    Light,
    Dark,
}

/// The interface language: one of the three the app has catalogues for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Language {
    /// Simplified Chinese.
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en")]
    En,
    #[serde(rename = "ja")]
    Ja,
}

/// A change to one part of the [`Appearance`], leaving the others as they are now,
/// whichever window changed them last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AppearanceChange {
    Theme(Theme),
    AllAsAuthored(bool),
    TextSize(u32),
    Zoom(u32),
    /// `None` follows the system language.
    Language(Option<Language>),
}

impl Default for Appearance {
    fn default() -> Self {
        Appearance {
            theme: Theme::System,
            all_as_authored: false,
            text_size: 16,
            zoom: 100,
            language: None,
        }
    }
}

impl Appearance {
    /// The same with its sizes kept within readable limits.
    fn readable(self) -> Appearance {
        Appearance {
            text_size: self.text_size.clamp(10, 32),
            zoom: self.zoom.clamp(50, 200),
            ..self
        }
    }
}

/// A language the app has no catalogue for (say, written by a later version) counts as
/// no choice, so the interface follows the system language again.
fn known_language<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Language>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| serde_json::from_value(value).ok()))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Kept {
    /// Keyed by Dictionary id.
    dictionaries: BTreeMap<String, Choices>,
    #[serde(flatten)]
    appearance: Appearance,
}

/// The reader's choices for one Dictionary.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Choices {
    /// Whether the Dictionary's Entries may load from or talk to the network. Off unless
    /// the reader turns it on.
    allow_network: bool,
    /// In the dark theme, whether the Dictionary keeps its own white page. Unset follows
    /// [`Appearance::all_as_authored`].
    #[serde(skip_serializing_if = "Option::is_none")]
    as_authored: Option<bool>,
}

impl Preferences {
    /// The preferences kept in `file`: every default when there is no such file yet, or
    /// when it was damaged and had to be [set aside](JsonFile::load).
    pub fn load(file: &Path) -> Result<Preferences> {
        let kept = JsonFile::load(file)?;
        Ok(Preferences { kept })
    }

    /// Where the preferences file went when it was found damaged.
    pub fn set_aside(&self) -> Option<&Path> {
        self.kept.set_aside()
    }

    /// How the page reads.
    pub fn appearance(&self) -> Appearance {
        self.kept.appearance.readable()
    }

    /// Changes one thing about how the page reads, a size to the nearest readable one.
    /// Changing [`Appearance::all_as_authored`] replaces the choices made for single
    /// Dictionaries.
    pub fn change_appearance(&mut self, change: AppearanceChange) -> Result<()> {
        self.kept.change(|kept| {
            let appearance = &mut kept.appearance;
            match change {
                AppearanceChange::Theme(theme) => appearance.theme = theme,
                AppearanceChange::Language(language) => appearance.language = language,
                AppearanceChange::TextSize(size) => appearance.text_size = size,
                AppearanceChange::Zoom(percent) => appearance.zoom = percent,
                AppearanceChange::AllAsAuthored(all) => {
                    appearance.all_as_authored = all;
                    for choices in kept.dictionaries.values_mut() {
                        choices.as_authored = None;
                    }
                    kept.forget_defaults();
                }
            }
            kept.appearance = kept.appearance.readable();
            Ok(())
        })
    }

    /// Whether the Dictionary with `dictionary_id` may use the network.
    pub fn allows_network(&self, dictionary_id: &str) -> bool {
        self.choices(dictionary_id).allow_network
    }

    /// Allows or forbids network access for one Dictionary.
    pub fn set_allows_network(&mut self, dictionary_id: &str, allow: bool) -> Result<()> {
        self.choose(dictionary_id, |choices| choices.allow_network = allow)
    }

    /// Whether, in the dark theme, the Dictionary shows as authored on its white page
    /// rather than recoloured.
    pub fn as_authored(&self, dictionary_id: &str) -> bool {
        self.choices(dictionary_id)
            .as_authored
            .unwrap_or(self.kept.appearance.all_as_authored)
    }

    /// Shows one Dictionary as authored, or recoloured, in the dark theme.
    pub fn set_as_authored(&mut self, dictionary_id: &str, as_authored: bool) -> Result<()> {
        let choice = (as_authored != self.kept.appearance.all_as_authored).then_some(as_authored);
        self.choose(dictionary_id, |choices| choices.as_authored = choice)
    }

    fn choices(&self, dictionary_id: &str) -> Choices {
        let choices = self.kept.dictionaries.get(dictionary_id);
        choices.cloned().unwrap_or_default()
    }

    fn choose(&mut self, dictionary_id: &str, choice: impl FnOnce(&mut Choices)) -> Result<()> {
        self.kept.change(|kept| {
            choice(
                kept.dictionaries
                    .entry(dictionary_id.to_owned())
                    .or_default(),
            );
            kept.forget_defaults();
            Ok(())
        })
    }
}

impl Kept {
    /// A Dictionary whose choices are all defaults again needs no mention.
    fn forget_defaults(&mut self) {
        self.dictionaries
            .retain(|_, choices| *choices != Choices::default());
    }
}
