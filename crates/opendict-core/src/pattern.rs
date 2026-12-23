//! Wildcard patterns: `*` stands for any run of characters, `?` for exactly one.

use crate::signature::Sieve;

/// A query with wildcards in it, matched against index keys.
pub(crate) struct Pattern<'a> {
    pattern: &'a str,
}

impl<'a> Pattern<'a> {
    /// The pattern in `key`, an index key, if it has a wildcard in it.
    pub fn parse(key: &'a str) -> Option<Pattern<'a>> {
        key.contains(['*', '?']).then_some(Pattern { pattern: key })
    }

    /// The characters before the first wildcard. Every match starts with them.
    pub fn prefix(&self) -> &'a str {
        self.pattern.split(['*', '?']).next().unwrap_or("")
    }

    /// What a key's signature must show for the key to match.
    pub fn sieve(&self) -> Sieve {
        let fixed = self.pattern.chars().filter(|&c| c != '*').count();
        let shortest = u32::try_from(fixed).unwrap_or(u32::MAX);
        let open_ended = self.pattern.contains('*');
        let letters = self.pattern.chars().filter(|c| !matches!(c, '*' | '?'));
        Sieve::holding(
            letters,
            shortest,
            if open_ended { u32::MAX } else { shortest },
        )
    }

    /// Whether the whole of `key` matches the pattern.
    pub fn matches(&self, key: &str) -> bool {
        let (mut pattern, mut rest) = (self.pattern.chars(), key.chars());
        // What followed the last `*`, and what it has not taken of the key so far.
        let mut star: Option<(std::str::Chars<'_>, std::str::Chars<'_>)> = None;
        loop {
            let at = (pattern.clone(), rest.clone());
            match (pattern.next(), rest.next()) {
                (Some('*'), _) => {
                    rest = at.1;
                    star = Some((pattern.clone(), rest.clone()));
                }
                (Some(p), Some(c)) if p == '?' || p == c => {}
                (None, None) => return true,
                // Let the last `*` take one more character and try again.
                _ => {
                    let Some((after, taken)) = &mut star else {
                        return false;
                    };
                    if taken.next().is_none() {
                        return false;
                    }
                    pattern = after.clone();
                    rest = taken.clone();
                }
            }
        }
    }
}
