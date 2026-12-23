//! Reading Entry HTML without rendering it.
//!
//! Entry HTML is untrusted and often malformed. This finds its tags, attributes and text
//! the way an HTML tokenizer does, never fails, and takes time in proportion to the
//! length of the text whatever is in it.

use std::borrow::Cow;

/// A piece of a document: see [`pieces`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Piece<'a> {
    /// Text as written, character references and all.
    Text(&'a str),
    /// The start tag of an element that has an end.
    Open(Tag<'a>),
    /// A start tag that stands alone: a void element, or `<x/>`.
    Alone(Tag<'a>),
    Close,
}

/// A start tag.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Tag<'a> {
    /// As written, in whatever letter case.
    pub name: &'a str,
    /// Everything between the name and the closing `>`.
    attributes: &'a str,
}

impl<'a> Tag<'a> {
    /// The value of the attribute called `name` with its character references decoded;
    /// empty when it has none. The first one counts, as in a browser.
    pub fn attribute(&self, name: &str) -> Option<Cow<'a, str>> {
        attributes(self.attributes)
            .find(|(known, _)| known.eq_ignore_ascii_case(name))
            .map(|(_, value)| decode(value))
    }
}

/// The pieces of `html` in order. Comments, declarations and the contents of `script` and
/// `style` are left out.
pub(crate) fn pieces(html: &str) -> Pieces<'_> {
    Pieces { rest: html }
}

#[derive(Clone)]
pub(crate) struct Pieces<'a> {
    rest: &'a str,
}

impl<'a> Iterator for Pieces<'a> {
    type Item = Piece<'a>;

    fn next(&mut self) -> Option<Piece<'a>> {
        loop {
            let rest = self.rest;
            if rest.is_empty() {
                return None;
            }
            let Some(after) = rest.strip_prefix('<') else {
                return Some(self.text(rest.find('<')));
            };
            match after.as_bytes().first() {
                Some(b'!' | b'?') => {
                    self.rest = match after.strip_prefix("!--") {
                        Some(comment) => after_match(comment, "-->"),
                        None => after_match(after, ">"),
                    };
                }
                Some(b'/') => {
                    self.rest = after_match(after, ">");
                    let name = &after[1..];
                    if !is_void(&name[..name_end(name)]) {
                        return Some(Piece::Close);
                    }
                }
                Some(first) if first.is_ascii_alphabetic() => {
                    let (name, tail) = after.split_at(name_end(after));
                    let end = tag_end(tail);
                    let attributes = &tail[..end];
                    let tag = Tag { name, attributes };
                    self.rest = tail[end..].strip_prefix('>').unwrap_or("");
                    if name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style") {
                        self.rest = after_raw_text(self.rest, name);
                    } else if is_void(name) || attributes.ends_with('/') {
                        return Some(Piece::Alone(tag));
                    } else {
                        return Some(Piece::Open(tag));
                    }
                }
                // A stray `<` is text.
                _ => return Some(self.text(after.find('<').map(|at| at + 1))),
            }
        }
    }
}

impl<'a> Pieces<'a> {
    /// The text up to `end`, or all that is left.
    fn text(&mut self, end: Option<usize>) -> Piece<'a> {
        let (text, rest) = self.rest.split_at(end.unwrap_or(self.rest.len()));
        self.rest = rest;
        Piece::Text(text)
    }
}

/// The `rel` keywords of `<link>` that make the engine open connections or fetch ahead on
/// its own. Chromium opens a connection for `preconnect` whatever the content security
/// policy says, so a Dictionary without network access could still reach a host.
const RESOURCE_HINTS: &[&str] = &[
    "preconnect",
    "dns-prefetch",
    "prefetch",
    "prerender",
    "preload",
    "modulepreload",
];

/// Entry HTML without its resource hints: every `<link>` whose `rel` names one becomes a
/// `<param>`, an element that is as empty and does nothing at all.
///
/// Whether a `<link` in the text is a tag, or part of a comment, a script or another tag's
/// attribute, depends on everything before it. So each one is judged by itself, as if it
/// were a tag: read the way an HTML tokenizer reads one (any letter case, attributes split
/// by white space or `/`, quoted or bare values, character references in values), no
/// markup around it can hide it. Only the name is changed, so nothing else is read
/// differently afterwards, and no new tag comes about.
pub fn without_resource_hints(html: &str) -> Cow<'_, str> {
    const LINK: &str = "link";
    let mut out = String::new();
    let mut copied = 0;
    for (at, _) in html.match_indices('<') {
        let from = at + 1;
        let name = html.get(from..from + LINK.len());
        if !name.is_some_and(|name| name.eq_ignore_ascii_case(LINK)) {
            continue;
        }
        let after = &html[from + LINK.len()..];
        let ends = |c| is_space(c) || matches!(c, '/' | '>');
        if after.starts_with(ends) && may_hint(after) {
            out.push_str(&html[copied..from]);
            out.push_str("param");
            copied = from + LINK.len();
        }
    }
    if copied == 0 {
        return Cow::Borrowed(html);
    }
    out.push_str(&html[copied..]);
    Cow::Owned(out)
}

/// Whether the `<link` that `after` follows may be a resource hint.
///
/// Reads no further than the next `<`. A tag that goes on past one before its `rel` is
/// known is taken for a hint: nobody writes one in earnest, and reading on from every
/// `<link` could take time in proportion to the square of the Entry's length.
fn may_hint(after: &str) -> bool {
    let end = after.find('<').map_or(after.len(), |at| at + 1);
    for (name, value) in attributes(&after[..end]) {
        if name.contains('<') || value.contains('<') {
            return true;
        }
        // Only the first one counts.
        if name.eq_ignore_ascii_case("rel") {
            return decode(value).split(is_space).any(|word| {
                RESOURCE_HINTS
                    .iter()
                    .any(|hint| word.eq_ignore_ascii_case(hint))
            });
        }
    }
    false
}

/// What follows the first `end` in `text`; nothing if there is none.
fn after_match<'a>(text: &'a str, end: &str) -> &'a str {
    text.find(end).map_or("", |at| &text[at + end.len()..])
}

/// What follows the end tag of the `script` or `style` element whose contents start at
/// `text`.
fn after_raw_text<'a>(text: &'a str, name: &str) -> &'a str {
    let mut rest = text;
    while let Some(at) = rest.find("</") {
        rest = &rest[at + 2..];
        if name_end(rest) == name.len() && rest[..name.len()].eq_ignore_ascii_case(name) {
            return after_match(rest, ">");
        }
    }
    ""
}

fn name_end(text: &str) -> usize {
    text.find(|c| is_space(c) || matches!(c, '/' | '>'))
        .unwrap_or(text.len())
}

/// Where the `>` that ends the tag is, from after its name: one inside a quoted value
/// does not end it.
fn tag_end(text: &str) -> usize {
    let mut rest = attributes(text);
    rest.by_ref().for_each(drop);
    text.len() - rest.rest.len()
}

/// The attributes written in `text`, from after a tag's name, up to the `>` that ends the
/// tag: names and values as written, in order.
fn attributes(text: &str) -> Attributes<'_> {
    Attributes { rest: text }
}

struct Attributes<'a> {
    rest: &'a str,
}

impl<'a> Iterator for Attributes<'a> {
    type Item = (&'a str, &'a str);

    fn next(&mut self) -> Option<(&'a str, &'a str)> {
        self.rest = self.rest.trim_start_matches(|c| is_space(c) || c == '/');
        if self.rest.is_empty() || self.rest.starts_with('>') {
            return None;
        }
        // The name: up to white space, `/`, `>` or `=` (a leading `=` belongs to it).
        let first = self.rest.chars().next().map_or(0, char::len_utf8);
        let end = self.rest[first..]
            .find(|c| is_space(c) || matches!(c, '/' | '>' | '='))
            .map_or(self.rest.len(), |at| first + at);
        let (name, rest) = self.rest.split_at(end);
        let Some(value) = rest.trim_start_matches(is_space).strip_prefix('=') else {
            self.rest = rest;
            return Some((name, ""));
        };
        let value = value.trim_start_matches(is_space);
        let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''));
        let (value, rest) = match quote {
            Some(quote) => value[1..].split_once(quote).unwrap_or((&value[1..], "")),
            None => value.split_at(
                value
                    .find(|c| is_space(c) || c == '>')
                    .unwrap_or(value.len()),
            ),
        };
        self.rest = rest;
        Some((name, value))
    }
}

/// The white space of HTML markup.
fn is_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\x0c' | '\r' | ' ')
}

/// Elements that have no contents, and so no end.
fn is_void(name: &str) -> bool {
    const VOID: &[&str] = &[
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source",
        "track", "wbr",
    ];
    VOID.iter().any(|void| void.eq_ignore_ascii_case(name))
}

/// The named character references that turn up in Entries, and the two of white space, which
/// parts one `rel` keyword from the next. No other name spells a character that matters in
/// [`RESOURCE_HINTS`].
const NAMED: &[(&str, char)] = &[
    ("amp", '&'),
    ("lt", '<'),
    ("gt", '>'),
    ("quot", '"'),
    ("apos", '\''),
    ("nbsp", '\u{a0}'),
    ("Tab", '\t'),
    ("NewLine", '\n'),
];

/// `text` with its character references decoded: the numeric ones, which need no `;`, and
/// the few [`NAMED`] ones, which do. Others are left as written.
pub(crate) fn decode(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let decoded = match rest.strip_prefix('#') {
            Some(number) => numeric(number),
            None => NAMED.iter().find_map(|(name, c)| {
                let after = rest.strip_prefix(name)?.strip_prefix(';')?;
                Some((*c, after))
            }),
        };
        match decoded {
            Some((c, after)) => {
                out.push(c);
                rest = after;
            }
            None => out.push('&'),
        }
    }
    out.push_str(rest);
    Cow::Owned(out)
}

/// The character a numeric reference names, from after its `#`, and what follows it.
fn numeric(text: &str) -> Option<(char, &str)> {
    let (digits, radix) = match text.strip_prefix(['x', 'X']) {
        Some(hex) => (hex, 16),
        None => (text, 10),
    };
    let end = digits
        .find(|c: char| !c.is_digit(radix))
        .unwrap_or(digits.len());
    let c = char::from_u32(u32::from_str_radix(&digits[..end], radix).ok()?)?;
    let after = &digits[end..];
    Some((c, after.strip_prefix(';').unwrap_or(after)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hrefs(html: &str) -> Vec<String> {
        pieces(html)
            .filter_map(|piece| match piece {
                Piece::Open(tag) | Piece::Alone(tag) => tag.attribute("href"),
                _ => None,
            })
            .map(Cow::into_owned)
            .collect()
    }

    #[test]
    fn reads_quoted_bare_and_referenced_values_but_not_lookalikes() {
        let html = r#"<a HREF = "one">x</a><a data-href="no"><a href='two&#39;s'><a href=three&amp;four>
            <a title="a > b" href=five/>href="no" <!-- <a href=no> --><script>"<a href=no>"</script>"#;
        assert_eq!(hrefs(html), ["one", "two's", "three&four", "five/"]);
    }

    #[test]
    fn survives_markup_that_never_ends() {
        assert_eq!(hrefs(r#"<a href="sound://a.mp3"#), ["sound://a.mp3"]);
        for html in [
            "<",
            "</",
            "<!",
            "<!--",
            "<a",
            "<script>",
            "a & b &bogus; &#xZZ;",
        ] {
            assert_eq!(hrefs(html), [] as [&str; 0], "{html}");
        }
        assert_eq!(
            decode("a & b &bogus; &#xZZ; &#65 &#x42;"),
            "a & b &bogus; &#xZZ; A B"
        );
    }

    #[test]
    fn text_is_everything_a_reader_sees() {
        let html = "1 <b>2</b><br>3 < 4<style>b{}</STYLE ><script>x</scripty></script>5<?xml?><!doctype html>";
        let text: String = pieces(html)
            .filter_map(|piece| match piece {
                Piece::Text(text) => Some(text),
                _ => None,
            })
            .collect();
        assert_eq!(text, "1 23 < 45");
    }
}
