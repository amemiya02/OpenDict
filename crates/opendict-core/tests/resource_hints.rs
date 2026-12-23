//! Entry HTML may not make the engine open connections by itself: `<link>` elements that ask
//! for that are taken out of action, however they are written and wherever they hide.

use opendict_core::without_resource_hints;

#[test]
fn hints_become_elements_that_do_nothing() {
    for (hint, inert) in [
        (
            r#"<LINK REL="Pre&#99;onnect" href="https://a.invalid/">"#,
            r#"<param REL="Pre&#99;onnect" href="https://a.invalid/">"#,
        ),
        (
            r#"<link/rel="icon dns-prefetch"/href=//a.invalid>"#,
            r#"<param/rel="icon dns-prefetch"/href=//a.invalid>"#,
        ),
        (
            "<link href='https://a.invalid/'\nrel = 'modulepreload'/>",
            "<param href='https://a.invalid/'\nrel = 'modulepreload'/>",
        ),
        (
            r#"<link rel="icon&Tab;preconnect" href=//a.invalid>"#,
            r#"<param rel="icon&Tab;preconnect" href=//a.invalid>"#,
        ),
        (
            "<link rel=icon&NewLine;prefetch href=//a.invalid>",
            "<param rel=icon&NewLine;prefetch href=//a.invalid>",
        ),
        (
            "<link rel=preload rel=icon>",
            "<param rel=preload rel=icon>",
        ),
    ] {
        assert_eq!(without_resource_hints(hint), inert);
    }
}

#[test]
fn everything_else_is_left_as_it_is() {
    for html in [
        r#"<link rel=stylesheet href="preload.css"><p>preconnect</p>"#,
        r#"<link href="a.css" rel="stylesheet"<div>A tag its author forgot to end</div>"#,
        "<link rel=icon rel=preconnect>",
        "<link href=a.css>",
        "<linker rel=preconnect>",
        "1 < 2, 掛ける <",
    ] {
        assert_eq!(without_resource_hints(html), html);
    }
}

/// What looks like a comment, a script or an attribute to one reader is markup to another.
#[test]
fn a_hint_cannot_hide_behind_other_markup() {
    for hidden in [
        r#"<!-- <link title=" --><link rel=preconnect href=//a.invalid><!-- " -->"#,
        r#"<link title='<link rel=preconnect href=//a.invalid>'>"#,
        r#"<script>"<link title='"</script><link rel=preconnect href=//a.invalid>'"#,
        // Taking a hint out must not leave another behind.
        r#"<li<link rel=preconnect>nk rel=preconnect href=//a.invalid>"#,
        r#"<li<link rel=preconnect><link rel=preconnect>nk rel=preconnect href=//a.invalid>"#,
    ] {
        let html = without_resource_hints(hidden).to_ascii_lowercase();
        let tags: Vec<&str> = html.split("<link").skip(1).collect();
        assert!(
            tags.iter().all(|tag| !tag.contains("preconnect")),
            "{hidden} became {html}"
        );
    }
}
