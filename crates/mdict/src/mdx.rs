use std::ops::Range;
use std::path::Path;
use std::sync::OnceLock;

use crate::error::Result;
use crate::file::{AllKeys, Kind, Sections};
use crate::header::Header;
use crate::registration::Registration;

/// An open MDX file: headwords and the records filed under them.
///
/// Opening reads only the header and the tables of the key and record sections, so it
/// costs about the same for a file of any size, and a damaged block is reported only when
/// something in it is asked for.
///
/// [`Mdx::lookup`] and [`Mdx::headwords`] read every key the first time and keep them. An
/// application with an index of its own reads the keys once with [`Mdx::keys`], then
/// records by where they lie with [`Mdx::record`]; nothing is kept for it.
pub struct Mdx {
    sections: Sections,
    all: OnceLock<AllKeys>,
}

/// What a headword's record says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Record {
    /// The Entry's text (usually HTML), decoded to Unicode.
    Text(String),
    /// A redirect (`@@@LINK=`) to another headword. The parser reports it; following it
    /// is the caller's decision.
    Link(String),
}

impl Mdx {
    /// Opens an MDX file. The file is memory-mapped.
    pub fn open(path: impl AsRef<Path>) -> Result<Mdx> {
        Self::open_with(path.as_ref(), None)
    }

    /// Opens an MDX file that may need a registration code (`Encrypted="1"`), unlocking
    /// it with `registration`. A file that needs none opens as with [`Mdx::open`].
    pub fn open_registered(path: impl AsRef<Path>, registration: &Registration) -> Result<Mdx> {
        Self::open_with(path.as_ref(), Some(registration))
    }

    fn open_with(path: &Path, registration: Option<&Registration>) -> Result<Mdx> {
        Ok(Mdx {
            sections: Sections::open(path, Kind::Mdx, registration)?,
            all: OnceLock::new(),
        })
    }

    /// The file's header.
    pub fn header(&self) -> &Header {
        &self.sections.header
    }

    /// Every headword in the order the file stores them. A headword filed more than once
    /// appears more than once.
    pub fn headwords(&self) -> Result<impl Iterator<Item = &str>> {
        Ok(self.all()?.keys.iter().map(|key| key.text.as_str()))
    }

    /// The records filed under exactly this headword (no case folding or other
    /// normalisation), in file order. Empty when the file does not have the headword.
    pub fn lookup(&self, headword: &str) -> Result<Vec<Record>> {
        self.all()?
            .filed_under(headword)
            .map(|span| self.record(span))
            .collect()
    }

    fn all(&self) -> Result<&AllKeys> {
        self.sections.all_keys(&self.all, str::to_owned)
    }

    /// How many keys (headwords, repeats included) the file says it holds.
    pub fn key_count(&self) -> usize {
        self.sections.key_count
    }

    /// Every key in file order: the headword, and where its record starts in the
    /// decompressed record stream. Key blocks are decompressed one at a time as the
    /// iterator reaches them. After an error the iterator ends.
    ///
    /// A record ends where the next larger start among all keys begins, or at
    /// [`Mdx::record_stream_len`] for the last record. Several keys may share a start.
    pub fn keys(&self) -> impl Iterator<Item = Result<(String, u64)>> + '_ {
        let mut failed = false;
        (0..self.sections.key_block_count())
            .map_while(move |index| {
                let block = (!failed).then(|| self.sections.key_block(index))?;
                failed = block.is_err();
                Some(block)
            })
            .flat_map(|block| {
                let (keys, error) = match block {
                    Ok(keys) => (keys, None),
                    Err(error) => (Vec::new(), Some(Err(error))),
                };
                keys.into_iter()
                    .map(|key| Ok((key.text, key.record_offset)))
                    .chain(error)
            })
    }

    /// The length of the decompressed record stream: where the last record ends.
    pub fn record_stream_len(&self) -> u64 {
        self.sections.record_stream_len()
    }

    /// The record that lies at `span` of the decompressed record stream, decompressing
    /// only the blocks that hold it. A span outside the stream is reported as damage.
    pub fn record(&self, span: Range<u64>) -> Result<Record> {
        let bytes = self.sections.record_bytes(span)?;
        Ok(decode_record(&self.sections.encoding.decode(&bytes)))
    }
}

/// Reads a decoded record: text ending in a NUL (and usually CR LF before it), or a redirect.
fn decode_record(text: &str) -> Record {
    let text = text.trim_end_matches(['\0', '\r', '\n']);
    match text.strip_prefix("@@@LINK=") {
        Some(target) => Record::Link(target.lines().next().unwrap_or("").trim().to_owned()),
        None => Record::Text(text.to_owned()),
    }
}
