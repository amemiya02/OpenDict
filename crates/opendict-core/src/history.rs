use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::json_file::JsonFile;

/// The headwords the reader committed Lookups for (Enter, a click, a followed link),
/// newest first, each listed once. Every change is written straight away.
#[derive(Debug, Clone)]
pub struct History {
    kept: JsonFile<Kept>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    /// Newest first.
    #[serde(default)]
    headwords: Vec<String>,
}

impl History {
    /// How many Lookups History keeps; older ones fall off the end.
    pub const LIMIT: usize = 1000;

    /// The History kept in `file`: empty when there is none yet, or when the file was
    /// damaged and had to be [set aside](JsonFile::load).
    pub fn load(file: &Path) -> Result<History> {
        let kept = JsonFile::load(file)?;
        Ok(History { kept })
    }

    /// Where the History file went when it was found damaged.
    pub fn set_aside(&self) -> Option<&Path> {
        self.kept.set_aside()
    }

    /// The recorded headwords, newest first.
    pub fn headwords(&self) -> &[String] {
        &self.kept.headwords
    }

    /// Records a Lookup of `headword` as the newest. A headword already in History moves
    /// to the top. Blank text is not a Lookup and is ignored.
    pub fn record(&mut self, headword: &str) -> Result<()> {
        let headword = headword.trim();
        let newest = self.kept.headwords.first().map(String::as_str);
        if headword.is_empty() || newest == Some(headword) {
            return Ok(());
        }
        self.kept.change(|kept| {
            kept.headwords.retain(|known| known != headword);
            kept.headwords.insert(0, headword.to_owned());
            kept.headwords.truncate(Self::LIMIT);
            Ok(())
        })
    }

    /// Forgets one Lookup.
    pub fn forget(&mut self, headword: &str) -> Result<()> {
        self.kept.change(|kept| {
            kept.headwords.retain(|known| known != headword);
            Ok(())
        })
    }

    /// Forgets every Lookup.
    pub fn clear(&mut self) -> Result<()> {
        self.kept.change(|kept| {
            kept.headwords.clear();
            Ok(())
        })
    }

    /// Takes the last change back.
    pub fn undo(&mut self) -> Result<()> {
        self.kept.undo()
    }
}
