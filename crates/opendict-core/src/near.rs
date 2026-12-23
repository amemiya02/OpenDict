//! Near matches: headwords spelt nearly like the query, for when nothing matches it.

use crate::index::{Start, StoredIndex};
use crate::merge::Filed;
use crate::signature::Sieve;

/// How far a key may be from the query's key to count as a near match: one slip in a
/// short word, two in a longer one. A single character has no near spelling: every other
/// one would be as near.
fn tolerance(length: usize) -> u32 {
    match length {
        0 | 1 => 0,
        2..=4 => 1,
        _ => 2,
    }
}

/// Up to `limit` headwords of `indexes` spelt nearly like `key`, nearest first, then in
/// index order.
pub(crate) fn near<'a>(
    indexes: impl Iterator<Item = &'a StoredIndex>,
    key: &str,
    limit: usize,
) -> Vec<Filed<'a>> {
    let mut ruler = Ruler::new(key);
    if ruler.tolerance == 0 {
        return Vec::new();
    }
    let sieve = Sieve::near(key, ruler.tolerance);
    let mut found: Vec<(u32, &str, &str)> = Vec::new();
    for index in indexes {
        let mut last = None;
        for row in index.rows(Start::AtKey(""), sieve) {
            // A Dictionary that files a headword more than once counts once.
            if last.replace(row.name()) == Some(row.name()) {
                continue;
            }
            if let Some(distance) = ruler.distance(row.key) {
                found.push((distance, row.key, row.headword));
            }
        }
    }
    found.sort_unstable();
    found
        .chunk_by(|a, b| a == b)
        .take(limit)
        .map(|same| Filed {
            key: same[0].1,
            headword: same[0].2,
            count: same.len(),
        })
        .collect()
}

/// Measures how far keys are from one query, reusing its working space.
struct Ruler {
    query: Vec<char>,
    tolerance: u32,
    key: Vec<char>,
    /// Three rows of the edit-distance table: two rows back (for swaps), the last, this.
    rows: [Vec<u32>; 3],
}

impl Ruler {
    fn new(query: &str) -> Ruler {
        let query: Vec<char> = query.chars().collect();
        Ruler {
            tolerance: tolerance(query.len()),
            rows: std::array::from_fn(|_| vec![0; query.len() + 1]),
            query,
            key: Vec::new(),
        }
    }

    /// The number of single-character insertions, deletions, substitutions and swaps of
    /// adjacent characters that turn the query into `key`, if it is within tolerance.
    fn distance(&mut self, key: &str) -> Option<u32> {
        let (query, tolerance) = (&self.query, self.tolerance);
        self.key.clear();
        self.key.extend(key.chars());
        if query.len().abs_diff(self.key.len()) > tolerance as usize {
            return None;
        }
        let [before, last, row] = &mut self.rows;
        for (j, cost) in last.iter_mut().enumerate() {
            *cost = j as u32;
        }
        for (i, &c) in self.key.iter().enumerate() {
            row[0] = i as u32 + 1;
            let mut least = row[0];
            for (j, &q) in query.iter().enumerate() {
                let mut cost = (last[j] + u32::from(c != q))
                    .min(last[j + 1] + 1)
                    .min(row[j] + 1);
                if i > 0 && j > 0 && c == query[j - 1] && self.key[i - 1] == q {
                    cost = cost.min(before[j - 1] + 1);
                }
                row[j + 1] = cost;
                least = least.min(cost);
            }
            if least > tolerance {
                return None;
            }
            std::mem::swap(before, last);
            std::mem::swap(last, row);
        }
        Some(last[query.len()]).filter(|&cost| cost <= tolerance)
    }
}
