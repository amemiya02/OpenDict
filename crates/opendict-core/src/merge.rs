//! Reading the indexes of several Dictionaries as one.

use std::cmp::Reverse;
use std::collections::BinaryHeap;

use crate::index::Row;

/// A headword, and how many Dictionaries file it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Filed<'a> {
    pub key: &'a str,
    pub headword: &'a str,
    pub count: usize,
}

/// The first `limit` headwords of `sources`, each the rows of one Dictionary in index
/// order. Reads from each source only as far as it must.
pub(crate) fn merge<'a, I: Iterator<Item = Row<'a>>>(
    sources: impl Iterator<Item = I>,
    limit: usize,
) -> Vec<Filed<'a>> {
    let mut sources: Vec<I> = sources.collect();
    let mut next: BinaryHeap<_> = sources
        .iter_mut()
        .enumerate()
        .filter_map(|(source, rows)| Some(Reverse((rows.next()?.name(), source))))
        .collect();
    let mut found: Vec<Filed<'a>> = Vec::new();
    while let Some(Reverse((name, source))) = next.pop() {
        let full = found.len() == limit;
        match found.last_mut() {
            Some(last) if (last.key, last.headword) == name => last.count += 1,
            _ if full => break,
            _ => found.push(Filed {
                key: name.0,
                headword: name.1,
                count: 1,
            }),
        }
        // A Dictionary that files a headword more than once counts once.
        if let Some(row) = sources[source].find(|row| row.name() != name) {
            next.push(Reverse((row.name(), source)));
        }
    }
    found
}
