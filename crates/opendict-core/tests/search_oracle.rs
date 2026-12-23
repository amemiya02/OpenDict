//! The headword column against an oracle: whatever the index does to be fast, it offers
//! what reading every headword of every Dictionary and measuring each one would.

use std::collections::BTreeMap;

use opendict_core::Library;
use opendict_mdict_fixture::MdxBuilder;

/// The same numbers on every run (xorshift64*).
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 33) as usize % sides
    }

    /// Few letters, so that words fall near each other; every one is its own index key.
    fn word(&mut self, letters: &[char], longest: usize) -> String {
        let length = 1 + self.roll(longest);
        (0..length)
            .map(|_| letters[self.roll(letters.len())])
            .collect()
    }
}

/// How many Dictionaries file each headword, in index order.
type Filed = BTreeMap<String, usize>;

fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut table = vec![vec![0; b.len() + 1]; a.len() + 1];
    for i in 0..=a.len() {
        for j in 0..=b.len() {
            table[i][j] = if i == 0 || j == 0 {
                i.max(j)
            } else {
                let mut cost = (table[i - 1][j - 1] + usize::from(a[i - 1] != b[j - 1]))
                    .min(table[i - 1][j] + 1)
                    .min(table[i][j - 1] + 1);
                if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                    cost = cost.min(table[i - 2][j - 2] + 1);
                }
                cost
            };
        }
    }
    table[a.len()][b.len()]
}

fn matches(pattern: &[char], key: &[char]) -> bool {
    match pattern.split_first() {
        None => key.is_empty(),
        Some(('*', rest)) => (0..=key.len()).any(|taken| matches(rest, &key[taken..])),
        Some((p, rest)) => key
            .split_first()
            .is_some_and(|(c, key)| (*p == '?' || p == c) && matches(rest, key)),
    }
}

fn library(
    dice: &mut Dice,
    letters: &[char],
    longest: usize,
) -> (tempfile::TempDir, Library, Filed) {
    let folder = tempfile::tempdir().unwrap();
    let mut filed = Filed::new();
    for n in 0..4 {
        let words: Vec<String> = (0..300).map(|_| dice.word(letters, longest)).collect();
        let mut dictionary = MdxBuilder::new().title(&format!("Dictionary {n}"));
        for word in &words {
            dictionary = dictionary.entry(word, "<p>sample</p>"); // some more than once
        }
        dictionary
            .write_to(folder.path().join(format!("{n}.mdx")))
            .unwrap();
        for word in words.iter().collect::<std::collections::BTreeSet<_>>() {
            *filed.entry(word.clone()).or_default() += 1;
        }
    }
    let library = Library::open(folder.path()).unwrap();
    (folder, library, filed)
}

fn offered(items: Vec<opendict_core::Suggestion>) -> Vec<(String, usize)> {
    items.into_iter().map(|i| (i.headword, i.count)).collect()
}

/// Latin letters, kana and Chinese characters; and letters whose code points are 58 apart,
/// which share a bucket in every signature.
const ALPHABETS: [(&[char], usize); 4] = [
    (&['a', 'b', 'c', 'd'], 9),
    (&['あ', 'い', 'が', 'の'], 7),
    (&['一', '人', '大', 'a'], 5),
    (&['一', '\u{4e3a}', 'b', '\u{9c}'], 6),
];

#[test]
fn close_spellings_are_all_those_and_only_those_within_the_tolerance() {
    let mut dice = Dice(0x5EED_0001);
    let mut misses = 0;
    for (letters, longest) in ALPHABETS {
        let (_folder, library, filed) = library(&mut dice, letters, longest);
        for _ in 0..250 {
            let query = dice.word(letters, longest + 2);
            let suggestions = library.suggest(&query, 50);
            if !suggestions.near && !suggestions.miss {
                assert!(
                    suggestions.items[0].headword.starts_with(&query),
                    "{query}: {suggestions:?}"
                );
                continue;
            }
            misses += 1;
            let tolerance = match query.chars().count() {
                1 => 0,
                2..=4 => 1,
                _ => 2,
            };
            let mut close: Vec<(usize, String, usize)> = filed
                .iter()
                .map(|(word, count)| (distance(&query, word), word.clone(), *count))
                .filter(|(distance, ..)| *distance <= tolerance)
                .collect();
            close.sort();
            assert_eq!(suggestions.near, !close.is_empty(), "{query}");
            if suggestions.near {
                let close: Vec<_> = close.into_iter().map(|(_, w, c)| (w, c)).take(50).collect();
                assert_eq!(offered(suggestions.items), close, "{query}");
            }
        }
    }
    assert!(misses > 200, "only {misses} queries needed close spellings");
}

fn alike(word: &str) -> String {
    let one = |c| match c {
        'A' | 'á' => 'a',
        'B' => 'b',
        'カ' => 'か',
        '發' | '髮' => '发',
        _ => c,
    };
    word.chars().map(one).collect()
}

/// Letters the index does not tell apart: every headword has other spellings beside it.
#[test]
fn every_headword_typed_as_it_is_spelled_comes_first_and_none_comes_twice() {
    let mut dice = Dice(0x5EED_0003);
    let mut others = 0;
    for (letters, longest) in [
        (&['a', 'A', 'á', 'b', 'B'][..], 4),
        (&['か', 'カ', 'が', 'の'][..], 4),
        (&['发', '發', '髮', '人'][..], 3),
    ] {
        let (_folder, library, filed) = library(&mut dice, letters, longest);
        for (word, count) in &filed {
            for limit in [1, 2, 30] {
                let items = offered(library.suggest(word, limit).items);
                assert_eq!(items[0], (word.clone(), *count), "{word}");
                let different: std::collections::BTreeSet<_> = items.iter().collect();
                assert_eq!(different.len(), items.len(), "{word}: {items:?}");
                assert!(items.iter().all(|(item, count)| filed[item] == *count));
            }
            let next = library.suggest(word, 2).items.pop().unwrap().headword;
            others += usize::from(next != *word && alike(&next) == alike(word));
        }
    }
    assert!(others > 300, "only {others} had another spelling");
}

#[test]
fn a_pattern_offers_all_its_matches_and_only_those() {
    let mut dice = Dice(0x5EED_0002);
    let mut matched = 0;
    for (letters, longest) in ALPHABETS {
        let (_folder, library, filed) = library(&mut dice, letters, longest);
        let with_wildcards: Vec<char> = letters.iter().copied().chain(['*', '*', '?']).collect();
        for _ in 0..250 {
            let pattern = dice.word(&with_wildcards, longest);
            if !pattern.contains(['*', '?']) {
                continue;
            }
            let chars: Vec<char> = pattern.chars().collect();
            let expected: Vec<(String, usize)> = filed
                .iter()
                .filter(|(word, _)| matches(&chars, &word.chars().collect::<Vec<_>>()))
                .map(|(word, count)| (word.clone(), *count))
                .collect();
            let suggestions = library.suggest(&pattern, 40);
            assert_eq!(suggestions.miss, expected.is_empty(), "{pattern}");
            if suggestions.miss {
                continue;
            }
            matched += 1;
            // The first page, then on from its last headword to the end.
            let mut shown = offered(suggestions.items);
            loop {
                let last = shown.last().unwrap().0.clone();
                let more = offered(library.suggest_after(&pattern, &last, 40));
                if more.is_empty() {
                    break;
                }
                shown.extend(more);
            }
            assert_eq!(shown, expected, "{pattern}");
        }
    }
    assert!(matched > 300, "only {matched} patterns matched anything");
}
