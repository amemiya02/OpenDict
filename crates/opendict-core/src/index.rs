//! The headword index: every Dictionary's headwords in index order, each with where its
//! record lies, stored once per Dictionary in the data directory.
//!
//! Index order is by [`index_key`], then by the headword itself, then by the order the
//! file stores them. A [`Lookup`](crate::Library::look_up) finds a headword's records by
//! binary search; a pattern or a misspelt word reads the signature column, 8 bytes per
//! headword, and then only the rows whose signature could match.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use memmap2::Mmap;

use crate::format::Location;
use crate::normalization::{normalize, normalize_onto};
use crate::scan::Stamp;
use crate::signature::{Sieve, Signature};

/// The key a headword is filed under in index order: its [`normalize`]d form. The same
/// function orders the index and places a query in it. Changing it changes every stored
/// index: bump [`INDEX_VERSION`] with it so old indexes are rebuilt.
pub(crate) fn index_key(headword: &str) -> String {
    normalize(headword)
}

/// An index could not be read. The message is meant for the reader.
#[derive(Debug, thiserror::Error)]
#[error("its stored index is damaged; scan the Library again to rebuild it")]
pub(crate) struct Damaged;

/// The version of the stored index layout, of [`index_key`] and of [`Signature`]. An index
/// stored with another version is rebuilt.
const INDEX_VERSION: u32 = 3;

const MAGIC: &[u8; 4] = b"ODXI";

/// Stored layout, all numbers little-endian:
///
/// ```text
/// header      magic "ODXI", version u32, file size u64, modified seconds i64,
///             modified nanoseconds u32, reserved u32, signature of the file u64,
///             index length u64, row count u64
/// signatures  one u64 per row: the Signature of its key
/// table       one u32 per row: where the row starts, counted from the first row
/// rows        record start u64, record length u32, key length u32, headword length u32
///             (u32::MAX: the headword is the key), key bytes, headword bytes
/// ```
const HEADER_LEN: usize = 56;
const ROW_LEN: usize = 20;
const SAME_AS_KEY: u32 = u32::MAX;

/// A Dictionary's index as stored, memory-mapped (or held in memory for a Library that
/// is never saved).
pub(crate) struct StoredIndex {
    bytes: Bytes,
    rows: usize,
    /// Set for good once a row could not be read: the index must be built again.
    damaged: AtomicBool,
}

enum Bytes {
    Mapped(Mmap),
    Owned(Vec<u8>),
}

impl std::ops::Deref for Bytes {
    type Target = [u8];

    fn deref(&self) -> &[u8] {
        match self {
            Bytes::Mapped(map) => map,
            Bytes::Owned(bytes) => bytes,
        }
    }
}

/// One row of the index.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Row<'a> {
    pub key: &'a str,
    pub headword: &'a str,
    pub location: Location,
}

impl<'a> Row<'a> {
    /// What index order compares: rows that agree on it are the same headword.
    pub fn name(&self) -> (&'a str, &'a str) {
        (self.key, self.headword)
    }
}

impl StoredIndex {
    /// Lays out the index of `headwords` (in file order) for a Dictionary whose file
    /// carries `stamp`. `None` when it would pass what the layout can address (4 GiB).
    pub fn encode(headwords: Vec<(String, Location)>, stamp: &Stamp) -> Option<Vec<u8>> {
        /// A row to be. Its text lies in one buffer shared by all, the key and then the
        /// headword as they will be stored; the first bytes of the key are also kept
        /// here, because comparing those settles most of the sort.
        struct Draft {
            head: u64,
            at: u32,
            key_len: u32,
            headword_len: u32,
            location: Location,
        }
        impl Draft {
            fn text_len(&self) -> usize {
                let own = match self.headword_len {
                    SAME_AS_KEY => 0,
                    len => len,
                };
                (self.key_len + own) as usize
            }
            fn text<'a>(&self, texts: &'a str) -> &'a str {
                &texts[self.at as usize..][..self.text_len()]
            }
            fn name<'a>(&self, texts: &'a str) -> (&'a str, &'a str) {
                let (key, headword) = self.text(texts).split_at(self.key_len as usize);
                let same = self.headword_len == SAME_AS_KEY;
                (key, if same { key } else { headword })
            }
        }

        let mut texts = String::new();
        let mut rows: Vec<Draft> = Vec::with_capacity(headwords.len());
        for (headword, location) in headwords {
            let at = texts.len();
            normalize_onto(&mut texts, &headword);
            let key = &texts[at..];
            let mut head = [0; 8];
            let shown = key.len().min(8);
            head[..shown].copy_from_slice(&key.as_bytes()[..shown]);
            let key_len = key.len();
            let same = key == headword;
            if !same {
                texts.push_str(&headword);
            }
            // Every place in `texts` can be told by a u32.
            u32::try_from(texts.len()).ok()?;
            rows.push(Draft {
                head: u64::from_be_bytes(head),
                at: at as u32,
                key_len: key_len as u32,
                headword_len: if same {
                    SAME_AS_KEY
                } else {
                    headword.len() as u32
                },
                location,
            });
        }
        let texts = &*texts;
        // Stable: rows with the same key and headword keep the file's order.
        rows.sort_by(|a, b| {
            let heads = a.head.cmp(&b.head);
            heads.then_with(|| a.name(texts).cmp(&b.name(texts)))
        });

        let body_len = rows.len() * ROW_LEN + texts.len();
        u32::try_from(body_len).ok()?;
        let total = HEADER_LEN + rows.len() * 12 + body_len;
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&INDEX_VERSION.to_le_bytes());
        out.extend_from_slice(&stamp.size.to_le_bytes());
        out.extend_from_slice(&stamp.modified_seconds.to_le_bytes());
        out.extend_from_slice(&stamp.modified_nanos.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&stamp.signature.to_le_bytes());
        out.extend_from_slice(&(total as u64).to_le_bytes());
        out.extend_from_slice(&(rows.len() as u64).to_le_bytes());
        for row in &rows {
            let (key, _) = row.name(texts);
            out.extend_from_slice(&Signature::of(key).0.to_le_bytes());
        }
        let mut at = 0;
        for row in &rows {
            out.extend_from_slice(&(at as u32).to_le_bytes());
            at += ROW_LEN + row.text_len();
        }
        for row in &rows {
            let length = row.location.end.saturating_sub(row.location.start);
            out.extend_from_slice(&row.location.start.to_le_bytes());
            out.extend_from_slice(&u32::try_from(length).ok()?.to_le_bytes());
            out.extend_from_slice(&row.key_len.to_le_bytes());
            out.extend_from_slice(&row.headword_len.to_le_bytes());
            out.extend_from_slice(row.text(texts).as_bytes());
        }
        debug_assert_eq!(out.len(), total);
        Some(out)
    }

    /// The index stored at `path`, if there is one, it is whole, and it was built from a
    /// file carrying `stamp`. Anything else (missing, older layout, another edition of
    /// the file, damaged) is `None`: the index must be built again.
    pub fn open(path: &Path, stamp: &Stamp) -> Option<StoredIndex> {
        let file = std::fs::File::open(path).ok()?;
        // SAFETY: the map is read-only. Index files are written only by OpenDict, beside
        // the final name and then renamed into place, so a mapped file is never rewritten.
        let map = unsafe { Mmap::map(&file) }.ok()?;
        Self::check(Bytes::Mapped(map), stamp)
    }

    /// An index held in memory, as [`StoredIndex::encode`] laid it out.
    pub fn from_bytes(bytes: Vec<u8>, stamp: &Stamp) -> Option<StoredIndex> {
        Self::check(Bytes::Owned(bytes), stamp)
    }

    fn check(bytes: Bytes, stamp: &Stamp) -> Option<StoredIndex> {
        let header = bytes.get(..HEADER_LEN)?;
        let u32_at = |at: usize| u32::from_le_bytes(header[at..at + 4].try_into().unwrap());
        let u64_at = |at: usize| u64::from_le_bytes(header[at..at + 8].try_into().unwrap());
        let whole = &header[..4] == MAGIC
            && u32_at(4) == INDEX_VERSION
            && u64_at(8) == stamp.size
            && u64_at(16) == stamp.modified_seconds as u64
            && u32_at(24) == stamp.modified_nanos
            && u64_at(32) == stamp.signature
            && u64_at(40) == bytes.len() as u64;
        let rows = usize::try_from(u64_at(48)).ok()?;
        let table_end = rows.checked_mul(12)?.checked_add(HEADER_LEN)?;
        (whole && table_end <= bytes.len()).then(|| StoredIndex {
            bytes,
            rows,
            damaged: AtomicBool::new(false),
        })
    }

    /// Whether a row turned out to be unreadable since the index was opened.
    pub fn is_damaged(&self) -> bool {
        self.damaged.load(Ordering::Relaxed)
    }

    fn row(&self, n: usize) -> Result<Row<'_>, Damaged> {
        self.read_row(n).ok_or_else(|| {
            self.damaged.store(true, Ordering::Relaxed);
            Damaged
        })
    }

    fn read_row(&self, n: usize) -> Option<Row<'_>> {
        let read = |at: usize, len: usize| self.bytes.get(at..at.checked_add(len)?);
        let u32_at = |at| Some(u32::from_le_bytes(read(at, 4)?.try_into().unwrap()));
        let table = HEADER_LEN + self.rows * 8;
        let body = HEADER_LEN + self.rows * 12;

        let at = body.checked_add(u32_at(table + n * 4)? as usize)?;
        let start = u64::from_le_bytes(read(at, 8)?.try_into().unwrap());
        let length = u32_at(at + 8)?;
        let key_len = u32_at(at + 12)? as usize;
        let headword_len = u32_at(at + 16)?;
        let text = |at, len| std::str::from_utf8(read(at, len)?).ok();
        let key = text(at + ROW_LEN, key_len)?;
        let headword = if headword_len == SAME_AS_KEY {
            key
        } else {
            text(at + ROW_LEN + key_len, headword_len as usize)?
        };
        Some(Row {
            key,
            headword,
            location: Location {
                start,
                end: start.checked_add(u64::from(length))?,
            },
        })
    }

    /// The first row for which `before` is false; rows for which it is true come first.
    fn partition_point(&self, before: impl Fn(&Row<'_>) -> bool) -> Result<usize, Damaged> {
        let (mut low, mut high) = (0, self.rows);
        while low < high {
            let middle = low + (high - low) / 2;
            if before(&self.row(middle)?) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        Ok(low)
    }

    /// Where the records filed under exactly `headword` lie, in the file's order.
    pub fn locations(&self, headword: &str) -> Result<Vec<Location>, Damaged> {
        let key = index_key(headword);
        let first = self.partition_point(|row| row.name() < (&key, headword))?;
        let mut locations = Vec::new();
        for n in first..self.rows {
            let row = self.row(n)?;
            if row.name() != (&key, headword) {
                break;
            }
            locations.push(row.location);
        }
        Ok(locations)
    }

    /// The rows from `start` on in index order, those that cannot pass `sieve` left out.
    /// A damaged row ends them (see [`StoredIndex::is_damaged`]).
    pub fn rows(&self, start: Start<'_>, sieve: Sieve) -> Rows<'_> {
        let first = match start {
            Start::AtKey("") => Ok(0),
            Start::AtKey(key) => self.partition_point(|row| row.key < key),
            Start::After(key, headword) => {
                self.partition_point(|row| row.name() <= (key, headword))
            }
        };
        Rows {
            index: self,
            next: first.unwrap_or(self.rows),
            end: self.rows,
            sieve,
        }
    }

    fn signatures(&self, from: usize, to: usize) -> impl Iterator<Item = Signature> + '_ {
        self.bytes[HEADER_LEN + from * 8..HEADER_LEN + to.max(from) * 8]
            .as_chunks()
            .0
            .iter()
            .map(|&bytes| Signature(u64::from_le_bytes(bytes)))
    }
}

/// Where in index order to start reading.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Start<'a> {
    /// At the first headword whose key is not before this key.
    AtKey(&'a str),
    /// After this headword, given as its key and itself.
    After(&'a str, &'a str),
}

/// Rows of one index in index order: see [`StoredIndex::rows`].
pub(crate) struct Rows<'a> {
    index: &'a StoredIndex,
    next: usize,
    end: usize,
    sieve: Sieve,
}

impl Rows<'_> {
    /// Only as far as the last key that starts with `prefix`.
    pub fn under(mut self, prefix: &str) -> Self {
        if !prefix.is_empty() {
            let end = self
                .index
                .partition_point(|row| row.key < prefix || row.key.starts_with(prefix));
            self.end = end.unwrap_or(self.next);
        }
        self
    }
}

impl<'a> Iterator for Rows<'a> {
    type Item = Row<'a>;

    fn next(&mut self) -> Option<Row<'a>> {
        let skipped = self
            .index
            .signatures(self.next, self.end)
            .position(|signature| self.sieve.may_pass(signature));
        let Some(skipped) = skipped else {
            self.next = self.end;
            return None;
        };
        let n = self.next + skipped;
        match self.index.row(n) {
            Ok(row) => {
                self.next = n + 1;
                Some(row)
            }
            Err(Damaged) => {
                self.next = self.end;
                None
            }
        }
    }
}
