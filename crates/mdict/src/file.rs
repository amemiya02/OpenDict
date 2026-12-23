//! The layout MDX and MDD files share: header, key section, record section.

use std::fs::File;
use std::ops::Range;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use memmap2::Mmap;

use crate::block;
use crate::bytes::{Reader, adler32};
use crate::error::{Error, Result};
use crate::header::Header;
use crate::registration::Registration;
use crate::salsa;

/// The format version, which sets the width of numbers and the shape of the key index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Version {
    /// 1.x: 32-bit numbers, a raw key index, no key section checksum.
    V1,
    /// 2.x: 64-bit numbers, a compressed and checksummed key index.
    V2,
}

impl Version {
    fn of(header: &Header) -> Result<Version> {
        let written = header.engine_version().trim();
        match written.parse::<f32>() {
            Ok(v) if (1.0..2.0).contains(&v) => Ok(Version::V1),
            Ok(v) if (2.0..3.0).contains(&v) => Ok(Version::V2),
            _ => Err(Error::UnsupportedVersion(written.to_owned())),
        }
    }

    /// Reads a size, count or offset in this version's width.
    fn number(self, reader: &mut Reader<'_>) -> Result<usize> {
        let n = match self {
            Version::V1 => u64::from(reader.u32_be()?),
            Version::V2 => reader.u64_be()?,
        };
        usize::try_from(n).map_err(|_| Error::Corrupt("a size does not fit in memory"))
    }

    fn width(self) -> usize {
        match self {
            Version::V1 => 4,
            Version::V2 => 8,
        }
    }
}

/// The text encoding of keys (and, in an MDX, records).
#[derive(Debug, Clone, Copy)]
pub(crate) struct TextEncoding {
    encoding: &'static encoding_rs::Encoding,
    /// Bytes per code unit; also the length of a NUL terminator.
    unit: usize,
}

impl TextEncoding {
    /// MDD keys are always UTF-16LE, whatever the header says.
    pub(crate) const UTF_16LE: TextEncoding = TextEncoding {
        encoding: encoding_rs::UTF_16LE,
        unit: 2,
    };

    /// The encoding an MDX header names. Empty means UTF-8.
    pub(crate) fn of(header: &Header) -> Result<TextEncoding> {
        let name = header.encoding().trim().to_ascii_uppercase();
        let (encoding, unit) = match name.as_str() {
            "" | "UTF-8" | "UTF8" => (encoding_rs::UTF_8, 1),
            "UTF-16" | "UTF16" | "UTF-16LE" => (encoding_rs::UTF_16LE, 2),
            // GB18030 is a superset of GBK, which is a superset of GB2312.
            "GBK" | "GB2312" | "GB18030" => (encoding_rs::GB18030, 1),
            "BIG5" | "BIG-5" => (encoding_rs::BIG5, 1),
            _ => {
                return Err(Error::Unsupported(format!(
                    "encoding {}",
                    header.encoding()
                )));
            }
        };
        Ok(TextEncoding { encoding, unit })
    }

    /// Decodes text, replacing malformed sequences rather than failing.
    pub(crate) fn decode(self, bytes: &[u8]) -> String {
        self.encoding
            .decode_without_bom_handling(bytes)
            .0
            .into_owned()
    }
}

/// Which kind of file is being read; it decides how keys are encoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Mdx,
    Mdd,
}

/// A key as stored: its text and where its record starts in the record stream.
pub(crate) struct Key {
    pub(crate) text: String,
    pub(crate) record_offset: u64,
}

/// The parts of an MDX or MDD file that are read at open: the header and the tables of
/// the key and record sections. Key blocks and record blocks are decompressed only when
/// asked for.
pub(crate) struct Sections {
    map: Mmap,
    pub(crate) header: Header,
    pub(crate) encoding: TextEncoding,
    version: Version,
    key_blocks: Vec<KeyBlock>,
    /// How many keys the key section says it holds.
    pub(crate) key_count: usize,
    records: RecordSection,
    /// The record blocks decompressed last, the most recent at the end.
    recent_blocks: Mutex<Vec<(usize, Arc<Vec<u8>>)>>,
}

/// Where a key block is stored, how many keys it holds, and the first and last keys the
/// key index names for it.
struct KeyBlock {
    entries: usize,
    /// The first and last keys of the block as the key index states them: hints only,
    /// not always the literal keys.
    first: String,
    last: String,
    file_start: usize,
    stored_len: usize,
    plain_len: usize,
}

/// Every key of a file, read in one go and kept, for looking records up by key.
pub(crate) struct AllKeys {
    /// Every key in file order.
    pub(crate) keys: Vec<Key>,
    /// The name each key is looked up by and its place in `keys`, sorted.
    names: Vec<(String, usize)>,
    /// Every distinct record start in ascending order (a record ends where the next
    /// begins), then the end of the record stream.
    record_starts: Vec<u64>,
}

impl AllKeys {
    /// Where the records filed under `name` lie, in file order.
    pub(crate) fn filed_under(&self, name: &str) -> impl Iterator<Item = Range<u64>> {
        let first = self
            .names
            .partition_point(|(known, _)| known.as_str() < name);
        self.names[first..]
            .iter()
            .take_while(move |(known, _)| known == name)
            .map(|&(_, at)| {
                let start = self.keys[at].record_offset;
                let next = self.record_starts.partition_point(|&s| s <= start);
                start..self.record_starts[next]
            })
    }
}

/// Where the record blocks are and how large each is once decompressed.
struct RecordSection {
    blocks: Vec<RecordBlock>,
    /// Size of the whole decompressed record stream.
    total: u64,
}

struct RecordBlock {
    /// Byte range of the stored block in the file.
    file_start: usize,
    stored_len: usize,
    /// Offset of the block's first byte in the decompressed record stream.
    stream_start: u64,
    plain_len: usize,
}

impl Sections {
    /// Opens a file and reads its header and section tables, but no key or record block.
    /// A file with `Encrypted="1"` needs the `registration` that unlocks it.
    pub(crate) fn open(
        path: &Path,
        kind: Kind,
        registration: Option<&Registration>,
    ) -> Result<Sections> {
        let file = File::open(path)?;
        // SAFETY: the map is read-only and owned by this value. OpenDict never writes
        // dictionary files; another process truncating one while it is open is outside
        // what any reader can defend against.
        let map = unsafe { Mmap::map(&file)? };
        let mut reader = Reader::new(&map);
        let header = Header::read(&mut reader)?;
        let version = Version::of(&header)?;
        let encrypted = header.encrypted();
        let header_keys = if encrypted & 1 != 0 {
            let keys = registration
                .and_then(|registration| registration.candidate_keys(&header))
                .ok_or(Error::Encrypted)?;
            Some(keys)
        } else {
            None
        };
        let encrypted_index = encrypted & 2 != 0;
        if encrypted_index && version == Version::V1 {
            return Err(Error::Unsupported(
                "an encrypted key index in format version 1".to_owned(),
            ));
        }
        let encoding = match kind {
            Kind::Mdx => TextEncoding::of(&header)?,
            Kind::Mdd => TextEncoding::UTF_16LE,
        };

        let (key_blocks, key_count, records) = read_tables(
            &map,
            &mut reader,
            version,
            encoding,
            encrypted_index,
            header_keys.as_deref(),
        )?;

        Ok(Sections {
            map,
            header,
            encoding,
            version,
            key_blocks,
            key_count,
            records,
            recent_blocks: Mutex::new(Vec::new()),
        })
    }

    pub(crate) fn key_block_count(&self) -> usize {
        self.key_blocks.len()
    }

    /// The first and last keys of key block `index`, as the key index states them. Hints
    /// only: check them against the block before relying on them.
    pub(crate) fn key_block_hints(&self, index: usize) -> (&str, &str) {
        let block = &self.key_blocks[index];
        (&block.first, &block.last)
    }

    /// Every key, read the first time it is asked for and then kept in `cell`, to be
    /// looked up by `name` of its text.
    pub(crate) fn all_keys<'a>(
        &self,
        cell: &'a OnceLock<AllKeys>,
        name: impl Fn(&str) -> String,
    ) -> Result<&'a AllKeys> {
        if let Some(all) = cell.get() {
            return Ok(all);
        }
        let mut keys = Vec::with_capacity(self.key_count.min(1 << 20));
        for index in 0..self.key_block_count() {
            keys.extend(self.key_block(index)?);
        }
        if keys.len() != self.key_count {
            return Err(Error::Corrupt("the key index does not add up"));
        }
        let mut record_starts: Vec<u64> = keys.iter().map(|key| key.record_offset).collect();
        record_starts.push(self.records.total);
        record_starts.sort_unstable();
        record_starts.dedup();
        if keys
            .iter()
            .any(|key| key.record_offset >= self.records.total)
        {
            return Err(Error::Corrupt(
                "a record offset lies past the record section",
            ));
        }
        let mut names: Vec<(String, usize)> = keys
            .iter()
            .enumerate()
            .map(|(at, key)| (name(&key.text), at))
            .collect();
        names.sort_unstable();
        Ok(cell.get_or_init(|| AllKeys {
            keys,
            names,
            record_starts,
        }))
    }

    /// Decompresses key block `index` and reads its keys.
    pub(crate) fn key_block(&self, index: usize) -> Result<Vec<Key>> {
        read_key_block(
            &self.map,
            self.version,
            self.encoding,
            &self.key_blocks[index],
        )
    }

    /// Size of the whole decompressed record stream: where the last record ends.
    pub(crate) fn record_stream_len(&self) -> u64 {
        self.records.total
    }

    /// The bytes of the record stream in `span`, decompressing only the blocks that hold
    /// them.
    pub(crate) fn record_bytes(&self, span: Range<u64>) -> Result<Vec<u8>> {
        let Range { start, end } = check(span, self.records.total)?;
        let blocks = &self.records.blocks;
        let mut index = blocks
            .partition_point(|b| b.stream_start <= start)
            .saturating_sub(1);
        let mut out = Vec::new();
        let mut at = start;
        while at < end {
            let block = blocks
                .get(index)
                .ok_or(Error::Corrupt("a record runs past the record section"))?;
            let plain = self.record_block(index, block)?;
            let from = (at - block.stream_start) as usize;
            let to = ((end - block.stream_start) as usize).min(plain.len());
            if from >= to {
                return Err(Error::Corrupt("a record runs past its block"));
            }
            out.extend_from_slice(&plain[from..to]);
            at = block.stream_start + to as u64;
            index += 1;
        }
        Ok(out)
    }

    /// Record block `index`, decompressed. The last few are kept: the records under one
    /// headword, the steps of its redirects and its neighbours usually share them.
    fn record_block(&self, index: usize, block: &RecordBlock) -> Result<Arc<Vec<u8>>> {
        const KEPT: usize = 4;
        let mut recent = self
            .recent_blocks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(at) = recent.iter().position(|(known, _)| *known == index) {
            recent[at..].rotate_left(1);
            return Ok(Arc::clone(&recent[recent.len() - 1].1));
        }
        let stored = self
            .map
            .get(block.file_start..block.file_start + block.stored_len)
            .ok_or(Error::Corrupt(
                "a record block lies past the end of the file",
            ))?;
        let plain = Arc::new(block::decompress(stored, block.plain_len)?);
        if recent.len() == KEPT {
            recent.remove(0);
        }
        recent.push((index, Arc::clone(&plain)));
        Ok(plain)
    }
}

/// Decompresses a key block and reads its keys.
fn read_key_block(
    map: &[u8],
    version: Version,
    encoding: TextEncoding,
    block: &KeyBlock,
) -> Result<Vec<Key>> {
    let stored = map
        .get(block.file_start..block.file_start + block.stored_len)
        .ok_or(Error::Corrupt("a key block lies past the end of the file"))?;
    let plain = block::decompress(stored, block.plain_len)?;
    let mut plain = Reader::new(&plain);
    let mut keys = Vec::with_capacity(block.entries.min(1 << 16));
    for _ in 0..block.entries {
        let record_offset = version.number(&mut plain)? as u64;
        let text = encoding.decode(plain.until_nul(encoding.unit)?);
        keys.push(Key {
            text,
            record_offset,
        });
    }
    Ok(keys)
}

/// What [`read_tables`] finds: where each key block lies, the key count, and the record
/// section's table.
type Tables = (Vec<KeyBlock>, usize, RecordSection);

/// Reads the key section's header and key index, steps over the key blocks, then reads
/// the record section's table. With `header_keys` (`Encrypted="1"`), the key section
/// header is decrypted with the candidate key that checks out.
fn read_tables(
    map: &[u8],
    reader: &mut Reader<'_>,
    version: Version,
    encoding: TextEncoding,
    encrypted_index: bool,
    header_keys: Option<&[[u8; 16]]>,
) -> Result<Tables> {
    let head_len = match version {
        Version::V1 => 16,
        Version::V2 => 40,
    };
    let stored = reader.take(head_len)?;
    let checksum = match version {
        Version::V1 => None,
        Version::V2 => Some(reader.u32_be()?),
    };
    let read_rest = |reader: &mut Reader<'_>, head: &[u8]| -> Result<Tables> {
        let (key_blocks, key_count) =
            read_key_index(reader, version, encoding, encrypted_index, head)?;
        let records = read_record_section(reader, version, key_count)?;
        Ok((key_blocks, key_count, records))
    };
    let Some(keys) = header_keys else {
        if checksum.is_some_and(|checksum| adler32(stored) != checksum) {
            return Err(Error::Corrupt(
                "the key section header checksum does not match",
            ));
        }
        return read_rest(reader, stored);
    };

    // `Encrypted="1"`: the dictionary key is the one that decrypts the header into one
    // that checks out.
    let room = reader.remaining();
    let mut heads = keys.iter().map(|key| {
        let mut head = stored.to_vec();
        salsa::apply_keystream(key, salsa::MDICT_ROUNDS, &mut head);
        head
    });
    match checksum {
        // Version 2 headers carry a checksum of the clear text, which settles it; damage
        // found after that is damage, not a wrong code.
        Some(checksum) => {
            let head = heads
                .find(|head| adler32(head) == checksum)
                .ok_or(Error::WrongRegistration)?;
            read_rest(reader, &head)
        }
        // Version 1 headers have none. A wrong key occasionally gives sizes that fit in
        // the file, so each plausible key is tried through the key index, the record
        // section table and every key block.
        None => {
            for head in heads.filter(|head| plausible_v1_head(head, room)) {
                let mut attempt = reader.clone();
                let Ok(tables) = read_rest(&mut attempt, &head) else {
                    continue;
                };
                let keys_read = tables.0.iter().try_fold(0usize, |count, block| {
                    read_key_block(map, version, encoding, block).map(|keys| count + keys.len())
                });
                if keys_read.is_ok_and(|count| count == tables.1) {
                    *reader = attempt;
                    return Ok(tables);
                }
            }
            Err(Error::WrongRegistration)
        }
    }
}

/// Reads the key index (key block info), given the key section header in the clear, and
/// steps over the key blocks without decompressing them. Returns where each block lies,
/// and the key count.
fn read_key_index(
    reader: &mut Reader<'_>,
    version: Version,
    encoding: TextEncoding,
    encrypted_index: bool,
    head: &[u8],
) -> Result<(Vec<KeyBlock>, usize)> {
    let mut head = Reader::new(head);
    let block_count = version.number(&mut head)?;
    let entry_count = version.number(&mut head)?;
    let info_plain_len = match version {
        Version::V1 => None,
        Version::V2 => Some(version.number(&mut head)?),
    };
    let info_stored_len = version.number(&mut head)?;
    let blocks_len = version.number(&mut head)?;

    let stored_info = reader.take(info_stored_len)?;
    let info = match info_plain_len {
        // Version 1 stores the key index raw.
        None => stored_info.to_vec(),
        Some(plain_len) if encrypted_index => {
            block::decompress(&block::decrypt_key_index(stored_info)?, plain_len)?
        }
        Some(plain_len) => block::decompress(stored_info, plain_len)?,
    };

    let unit = encoding.unit;
    let mut info = Reader::new(&info);
    let mut blocks = Vec::with_capacity(block_count.min(1 << 16));
    let blocks_start = reader.position();
    let mut file_start = blocks_start;
    let mut entries_seen = 0usize;
    for _ in 0..block_count {
        let entries = version.number(&mut info)?;
        // The first and last keys of the block: hints only, not always the literal keys.
        let mut hint = || -> Result<String> {
            let (len, terminator) = match version {
                Version::V1 => (usize::from(info.u8()?), 0),
                Version::V2 => (usize::from(info.u16_be()?), unit),
            };
            let text = encoding.decode(info.take(len * unit)?);
            info.take(terminator)?;
            Ok(text)
        };
        let first = hint()?;
        let last = hint()?;
        let stored_len = version.number(&mut info)?;
        let plain_len = version.number(&mut info)?;
        blocks.push(KeyBlock {
            entries,
            first,
            last,
            file_start,
            stored_len,
            plain_len,
        });
        file_start = file_start
            .checked_add(stored_len)
            .ok_or(Error::Corrupt("key blocks overflow"))?;
        entries_seen = entries_seen.saturating_add(entries);
    }
    if entries_seen != entry_count || file_start - blocks_start != blocks_len {
        return Err(Error::Corrupt("the key index does not add up"));
    }
    reader.take(blocks_len)?;
    Ok((blocks, entry_count))
}

/// Whether a decrypted version 1 key section header could be right: there are blocks
/// exactly when there are entries, no more blocks than entries, and the key index and key
/// blocks fit in the `room` left in the file. A wrong key gives random numbers, which
/// practically never pass.
fn plausible_v1_head(head: &[u8], room: usize) -> bool {
    let (words, _) = head.as_chunks::<4>();
    let [blocks, entries, info_len, blocks_len] =
        [0, 1, 2, 3].map(|i| u64::from(u32::from_be_bytes(words[i])));
    (blocks == 0) == (entries == 0) && blocks <= entries && info_len + blocks_len <= room as u64
}

/// Reads the record section: counts, the size table, then the blocks.
fn read_record_section(
    reader: &mut Reader<'_>,
    version: Version,
    key_count: usize,
) -> Result<RecordSection> {
    let block_count = version.number(reader)?;
    let entry_count = version.number(reader)?;
    let table_len = version.number(reader)?;
    let blocks_len = version.number(reader)?;
    if entry_count != key_count || Some(table_len) != block_count.checked_mul(2 * version.width()) {
        return Err(Error::Corrupt("the record section header does not add up"));
    }

    let mut sizes = Vec::with_capacity(block_count.min(1 << 20));
    for _ in 0..block_count {
        sizes.push((version.number(reader)?, version.number(reader)?));
    }
    let mut file_start = reader.position();
    let mut stream_start = 0u64;
    let mut blocks = Vec::with_capacity(sizes.len());
    for (stored_len, plain_len) in sizes {
        blocks.push(RecordBlock {
            file_start,
            stored_len,
            stream_start,
            plain_len,
        });
        file_start = file_start
            .checked_add(stored_len)
            .ok_or(Error::Corrupt("record blocks overflow"))?;
        stream_start = stream_start
            .checked_add(plain_len as u64)
            .ok_or(Error::Corrupt("record blocks overflow"))?;
    }
    if file_start - reader.position() != blocks_len {
        return Err(Error::Corrupt("the record block sizes do not add up"));
    }
    reader.take(blocks_len)?;
    Ok(RecordSection {
        blocks,
        total: stream_start,
    })
}

/// The longest record there can be, in bytes; far longer than any picture or recording in
/// a dictionary. The keys say where a record ends, so a damaged or hostile file could
/// otherwise have the whole record section, blown up a thousandfold, taken for one.
const MAX_RECORD: u64 = 256 * 1024 * 1024;

/// `span`, if there can be a record there in a record stream of `total` bytes.
fn check(span: Range<u64>, total: u64) -> Result<Range<u64>> {
    if span.start > span.end || span.end > total {
        return Err(Error::Corrupt("a record lies outside the record section"));
    }
    if span.end - span.start > MAX_RECORD {
        return Err(Error::Corrupt("a record is too long"));
    }
    Ok(span)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_lies_within_the_stream_and_is_no_longer_than_one_can_be() {
        let total = 4 * MAX_RECORD;
        for span in [0..0, 5..9, total..total, 1..MAX_RECORD + 1] {
            assert_eq!(check(span.clone(), total).unwrap(), span);
        }
        for span in [Range { start: 9, end: 5 }, 0..total + 1, 0..MAX_RECORD + 1] {
            assert!(matches!(check(span, total), Err(Error::Corrupt(_))));
        }
    }
}
