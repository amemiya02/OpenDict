//! Normalization: the differences in how a word is written that do not tell headwords
//! apart. The index files every headword under its normalised form and Lookup normalises
//! the query the same way, through the one function [`normalize`].
//!
//! Traditional characters fold to Simplified ones by OpenCC's character table
//! (`data/opencc-TSCharacters.txt`, Apache-2.0, see `data/opencc-LICENSE`).

use std::collections::HashMap;
use std::sync::OnceLock;

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::canonical_combining_class;

/// OpenCC's Traditional-to-Simplified character table: a Traditional character, a tab,
/// then its Simplified forms separated by spaces, the usual one first.
const TRADITIONAL_TO_SIMPLIFIED: &str = include_str!("../data/opencc-TSCharacters.txt");

/// `text` with the differences that do not distinguish headwords removed: Unicode
/// compatibility variants (full-width and half-width forms among them), letter case,
/// diacritics, the difference between katakana and hiragana, and the difference between
/// Traditional and Simplified Chinese characters.
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    normalize_onto(&mut out, text);
    out
}

/// Appends [`normalize`]d `text` to `out`.
pub fn normalize_onto(out: &mut String, text: &str) {
    let simple = simple();
    let start = out.len();
    for c in text.chars() {
        // Most headwords are made of characters that fold one by one.
        match simple.get(c as usize) {
            Some(&folded) if folded != NOT_SIMPLE => out.push(folded),
            _ => {
                out.truncate(start);
                out.push_str(&normalize_by_rule(text));
                return;
            }
        }
    }
}

/// What each character of the Basic Multilingual Plane folds to when that does not depend
/// on its neighbours; [`NOT_SIMPLE`] for the others.
fn simple() -> &'static [char] {
    static TABLE: OnceLock<Vec<char>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let fold = |n: u32| {
            let c = char::from_u32(n).filter(|&c| stands_alone(c))?;
            let folded = normalize_by_rule(c.encode_utf8(&mut [0; 4]));
            let mut folded = folded.chars();
            folded.next().filter(|_| folded.as_str().is_empty())
        };
        (0..0x1_0000)
            .map(|n| fold(n).unwrap_or(NOT_SIMPLE))
            .collect()
    })
}

/// No character folds to NUL but NUL itself, which can take the slow way.
const NOT_SIMPLE: char = '\0';

/// Whether `c` neither combines with a character before it nor changes with the ones
/// around it. Among these blocks only a combining mark (or a letter that decomposes to
/// one, like the half-width voicing marks) does the first, and only the Greek capital
/// sigma, which has a form of its own at the end of a word, does the second.
fn stands_alone(c: char) -> bool {
    let block = matches!(c,
        // Latin, phonetic letters, Greek, Cyrillic
        '\u{0001}'..='\u{052F}'
        // Latin and Greek with diacritics, punctuation, symbols
        | '\u{1E00}'..='\u{2BFF}'
        // CJK punctuation, kana, Chinese characters
        | '\u{2E80}'..='\u{A4CF}'
        | '\u{F900}'..='\u{FAFF}'
        // Full-width and half-width forms, Hangul apart
        | '\u{FF01}'..='\u{FF9F}');
    let mut parts = std::iter::once(c).nfkd();
    let starts = parts
        .clone()
        .next()
        .is_some_and(|first| canonical_combining_class(first) == 0);
    block && starts && parts.all(|part| part != 'Σ') && !matches!(c, '\u{3130}'..='\u{318F}')
}

fn normalize_by_rule(text: &str) -> String {
    let folded: String = text.nfkd().filter(|&c| !is_diacritic(c)).nfc().collect();
    let simplified = simplified();
    folded
        .to_lowercase()
        .chars()
        .map(|c| simplified.get(&c).copied().unwrap_or_else(|| hiragana(c)))
        .collect()
}

fn simplified() -> &'static HashMap<char, char> {
    static TABLE: OnceLock<HashMap<char, char>> = OnceLock::new();
    TABLE.get_or_init(|| {
        TRADITIONAL_TO_SIMPLIFIED
            .lines()
            .filter(|line| !line.starts_with('#'))
            .filter_map(|line| {
                let (traditional, simplified) = line.split_once('\t')?;
                let mut traditional = traditional.chars();
                let from = traditional
                    .next()
                    .filter(|_| traditional.as_str().is_empty())?;
                let to = simplified.chars().next()?;
                Some((from, to))
            })
            .collect()
    })
}

/// The hiragana for a katakana letter; any other character as it is.
fn hiragana(c: char) -> char {
    match c {
        // ァ..ヶ and the iteration marks ヽ ヾ sit 0x60 above their hiragana.
        'ァ'..='ヶ' | 'ヽ' | 'ヾ' => char::from_u32(c as u32 - 0x60).unwrap_or(c),
        _ => c,
    }
}

/// Combining marks that only add a diacritic to a letter. The kana voicing marks are
/// not among them: か and が are different words.
fn is_diacritic(c: char) -> bool {
    matches!(c,
        '\u{0300}'..='\u{036F}'
        | '\u{1AB0}'..='\u{1AFF}'
        | '\u{1DC0}'..='\u{1DFF}'
        | '\u{20D0}'..='\u{20FF}'
        | '\u{FE20}'..='\u{FE2F}')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Characters that combine, decompose, change letter case or depend on what stands
    /// around them, to set beside every character the short way handles.
    const NEIGHBOURS: [&str; 10] = [
        "", "a", "か", "\u{3099}", "\u{301}", "ｶ", "ﾞ", "Σ", "\u{1100}", "한",
    ];

    #[test]
    fn the_short_way_folds_as_the_rules_do() {
        let mut short = 0;
        for c in (0..0x1_0000).filter_map(char::from_u32) {
            short += usize::from(simple()[c as usize] != NOT_SIMPLE);
            for neighbour in NEIGHBOURS {
                for text in [format!("{neighbour}{c}"), format!("{c}{neighbour}")] {
                    assert_eq!(normalize(&text), normalize_by_rule(&text), "{text:?}");
                }
            }
        }
        assert!(short > 30_000, "only {short} characters go the short way");
    }

    #[test]
    fn the_short_way_folds_kana_voicing_marks_as_the_rules_do() {
        let kana: Vec<char> = ('ぁ'..='ヿ').collect();
        for a in &kana {
            for b in &kana {
                let text = format!("{a}{b}");
                assert_eq!(normalize(&text), normalize_by_rule(&text), "{text:?}");
            }
        }
    }
}
