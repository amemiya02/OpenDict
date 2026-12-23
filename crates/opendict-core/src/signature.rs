//! Signatures: 64 bits that say enough about a key to tell, without reading it, that it
//! cannot match. The index keeps them in a column of their own, so a search that must
//! look at every headword of every Dictionary reads 8 bytes for most of them.

/// The low 6 bits hold how many characters the key has (63: that many or more); the 58
/// above them hold which characters, each in the bucket its code point falls into. Two
/// characters may share a bucket, so a signature can pass a key that does not match, and
/// never turns away one that does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Signature(pub u64);

const LENGTH_BITS: u32 = 6;
const LONGEST: u32 = (1 << LENGTH_BITS) - 1;
const BUCKETS: u32 = u64::BITS - LENGTH_BITS;

impl Signature {
    pub fn of(key: &str) -> Signature {
        let (mut letters, mut length) = (0, 0u32);
        for c in key.chars() {
            letters |= bucket(c);
            length = length.saturating_add(1);
        }
        Signature(letters << LENGTH_BITS | u64::from(length.min(LONGEST)))
    }

    fn letters(self) -> u64 {
        self.0 >> LENGTH_BITS
    }

    fn length(self) -> u32 {
        (self.0 & u64::from(LONGEST)) as u32
    }
}

fn bucket(c: char) -> u64 {
    1 << (c as u32 % BUCKETS)
}

/// What a key's signature must show for the key to be worth reading.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Sieve {
    /// Every one of these letters, but for `missing` of them...
    letters: u64,
    missing: Slips,
    /// ...and no other letters, but for `extra` of them.
    extra: Slips,
    shortest: u32,
    longest: u32,
}

/// How many letters may differ.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slips {
    UpTo(u32),
    Any,
}

impl Sieve {
    /// Every key passes.
    pub const OPEN: Sieve = Sieve {
        letters: 0,
        missing: Slips::Any,
        extra: Slips::Any,
        shortest: 0,
        longest: u32::MAX,
    };

    /// Keys within `slips` edits of `key`: an edit adds at most one letter the key lacks,
    /// takes away at most one it has, and changes its length by at most one.
    pub fn near(key: &str, slips: u32) -> Sieve {
        let length = u32::try_from(key.chars().count()).unwrap_or(u32::MAX);
        Sieve {
            letters: Signature::of(key).letters(),
            missing: Slips::UpTo(slips),
            extra: Slips::UpTo(slips),
            shortest: length.saturating_sub(slips),
            longest: length.saturating_add(slips),
        }
    }

    /// Keys with every one of `letters` in them and at least `shortest`, at most
    /// `longest` characters.
    pub fn holding(letters: impl Iterator<Item = char>, shortest: u32, longest: u32) -> Sieve {
        Sieve {
            letters: letters.map(bucket).fold(0, |all, one| all | one),
            missing: Slips::UpTo(0),
            extra: Slips::Any,
            shortest,
            longest,
        }
    }

    #[inline]
    pub fn may_pass(&self, signature: Signature) -> bool {
        // A length of LONGEST stands for every length from there up.
        let length = signature.length();
        length >= self.shortest.min(LONGEST)
            && (length <= self.longest || length == LONGEST)
            && self.missing.allow(self.letters & !signature.letters())
            && self.extra.allow(signature.letters() & !self.letters)
    }
}

impl Slips {
    /// Whether at most this many bits are set in `letters`.
    #[inline]
    fn allow(self, mut letters: u64) -> bool {
        match self {
            Slips::Any => true,
            Slips::UpTo(slips) => {
                for _ in 0..slips {
                    letters &= letters.wrapping_sub(1); // clears the lowest bit set
                }
                letters == 0
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_key_passes_wherever_its_length_is_only_known_to_be_long() {
        let long = "ab".repeat(50);
        let signature = Signature::of(&long);
        assert!(Sieve::near(&"ab".repeat(50), 2).may_pass(signature));
        assert!(Sieve::holding("ab".chars(), 100, 100).may_pass(signature));
        assert!(!Sieve::near("ab", 2).may_pass(Signature::of("ababa")));
        assert!(!Sieve::holding("abc".chars(), 0, u32::MAX).may_pass(signature));
    }

    #[test]
    fn a_letter_more_a_letter_less_or_another_letter_is_one_slip() {
        let near = |a: &str, b: &str, slips| Sieve::near(a, slips).may_pass(Signature::of(b));
        for (a, b) in [
            ("word", "wordy"),
            ("word", "wrd"),
            ("word", "ward"),
            ("the", "teh"),
        ] {
            assert!(near(a, b, 1), "{a} {b}");
        }
        assert!(!near("word", "wart", 1));
        assert!(near("word", "wart", 2));
        assert!(!near("学習", "英語", 1));
    }
}
