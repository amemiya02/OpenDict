//! How a headword is said, read from its Entry where the Entry shows that plainly.
//!
//! Dictionary formats carry no pronunciation field: it is part of each Entry's HTML. This
//! looks for it the way a reader would, in three places, and gives up rather than guess:
//!
//! 1. an element the Dictionary marks as a pronunciation (`class="phon"`, `"pron"`, `"ipa"`,
//!    `"hatsuon"`, `"pinyin"`, …, or `data-type="発音"`);
//! 2. a phonetic transcription between slashes (`/ˈserɪf/`), recognised by its IPA letters;
//! 3. a Japanese reading in kana before the headword's brackets (`たべる【食べる】`).
//!
//! What it finds must also be able to be the headword's: a bilingual Dictionary marks the
//! pinyin of its translations and examples just as others mark the headword's own.
//!
//! The result is plain text, never markup.

use crate::markup::{Piece, Pieces, Tag, decode, pieces};

/// Class names Dictionaries give the element that holds a pronunciation. Compared without
/// regard to case.
const MARKS: &[&str] = &[
    "phon",
    "phonetic",
    "phonetics",
    "pron",
    "pronunciation",
    "pr",
    "ph",
    "ipa",
    "hatsuon",
    "pinyin",
    "ty_pinyin",
    "yomi",
];

/// Longer than this, a marked element holds more than a pronunciation.
const MAX_CHARS: usize = 64;
/// The longest transcription looked for between slashes.
const MAX_SLASHED: usize = 48;
/// How far into a marked element to read before giving it up as something longer.
const MAX_PIECES: usize = 64;
const MAX_BYTES: usize = 1024;

/// How `headword` is said, as this Entry's HTML shows it, if it shows it plainly.
pub fn pronunciation(headword: &str, html: &str) -> Option<String> {
    let reading = reading(html);
    let most = most_tones(headword, reading.is_some());
    marked(html, |said| most.is_none_or(|most| tones(said) <= most))
        .or_else(|| slashed(&all_text(html)))
        .or(reading)
}

/// The most tone marks how `headword` is said can have, or `None` if they mean nothing.
/// Pinyin gives itself away by them, with one for nearly every syllable and a syllable for
/// every Han character: a Japanese word has none, a Chinese one no more than characters.
fn most_tones(headword: &str, japanese: bool) -> Option<usize> {
    let han = headword.chars().filter(|&c| is_han(c)).count();
    if japanese || headword.chars().any(is_kana) {
        return Some(0);
    }
    (han > 0).then_some(han)
}

fn tones(said: &str) -> usize {
    said.chars()
        .filter(|&c| "āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ".contains(c))
        .count()
}

/// The text of the first element marked as a pronunciation that holds a short one which
/// `may_be` the headword's.
fn marked(html: &str, may_be: impl Fn(&str) -> bool) -> Option<String> {
    let mut pieces = pieces(html);
    while let Some(piece) = pieces.next() {
        if matches!(piece, Piece::Open(tag) if is_marked(&tag))
            // Reads ahead on a copy: a marked element with more in it than a
            // pronunciation may hold the one that counts.
            && let Some(found) = contents(pieces.clone())
            && may_be(&found)
        {
            return Some(found);
        }
    }
    None
}

/// The text of the element whose contents start at `pieces`, if it is short.
fn contents(pieces: Pieces<'_>) -> Option<String> {
    let mut text = String::new();
    let mut depth = 1;
    for (read, piece) in pieces.enumerate() {
        match piece {
            Piece::Open(_) => depth += 1,
            Piece::Close => depth -= 1,
            Piece::Alone(_) => {}
            Piece::Text(more) if text.len() + more.len() <= MAX_BYTES => {
                text.push_str(&decode(more));
            }
            Piece::Text(_) => return None,
        }
        if depth == 0 {
            break;
        }
        if read == MAX_PIECES {
            return None;
        }
    }
    short(&text)
}

/// Whether the tag marks its element as a pronunciation.
fn is_marked(tag: &Tag<'_>) -> bool {
    tag.attribute("class").is_some_and(|classes| {
        classes
            .split_whitespace()
            .any(|class| MARKS.iter().any(|mark| class.eq_ignore_ascii_case(mark)))
    }) || tag
        .attribute("data-type")
        .is_some_and(|kind| kind.trim() == "発音")
}

fn all_text(html: &str) -> String {
    let mut text = String::new();
    for piece in pieces(html) {
        if let Piece::Text(more) = piece {
            text.push_str(&decode(more));
        }
    }
    text
}

/// The first `/…/` in the Entry's text that holds IPA letters.
fn slashed(text: &str) -> Option<String> {
    let mut rest = text;
    while let Some(open) = rest.find('/') {
        let after = &rest[open + 1..];
        let close = after.find('/')?;
        let inner = &after[..close];
        if inner.chars().any(is_ipa_letter)
            && inner.chars().count() <= MAX_SLASHED
            && !inner.contains('\n')
        {
            return short(&format!("/{}/", inner.trim()));
        }
        rest = after;
    }
    None
}

/// The kana before `【` when the Entry opens with its headword written the Japanese way.
fn reading(html: &str) -> Option<String> {
    let mut kana = String::new();
    for piece in pieces(html) {
        let Piece::Text(more) = piece else { continue };
        for c in decode(more).chars() {
            match c {
                '【' => {
                    let kana = kana.trim();
                    return (!kana.is_empty() && kana.chars().all(is_kana))
                        .then(|| kana.to_owned());
                }
                c if is_kana(c) || c.is_whitespace() => kana.push(c),
                _ => return None,
            }
        }
    }
    None
}

/// `text` with its white space collapsed, if it is short enough to be a pronunciation.
fn short(text: &str) -> Option<String> {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!collapsed.is_empty() && collapsed.chars().count() <= MAX_CHARS).then_some(collapsed)
}

/// Letters found in IPA transcriptions and almost nowhere else.
fn is_ipa_letter(c: char) -> bool {
    // Stress and length marks, the few IPA letters outside the IPA Extensions block, then
    // that block (ə ɪ ʊ ʃ ʒ ɑ ɔ ʌ …).
    matches!(c, 'ˈ' | 'ˌ' | 'ː' | 'ˑ' | 'θ' | 'ð' | 'ŋ' | 'æ')
        || ('\u{0250}'..='\u{02AF}').contains(&c)
}

fn is_han(c: char) -> bool {
    // The unified ideographs with their extensions, and 々.
    matches!(c, '々' | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{20000}'..='\u{3FFFF}')
}

fn is_kana(c: char) -> bool {
    // Hiragana, then Katakana (with ・ and ー).
    matches!(c, '\u{3041}'..='\u{309F}' | '\u{30A0}'..='\u{30FF}')
}
