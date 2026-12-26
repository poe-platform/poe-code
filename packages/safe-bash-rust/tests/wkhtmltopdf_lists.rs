use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn rendered_text(html: &str) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
        html.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("wkhtmltopdf /input.html /output.pdf && pdftotext /output.pdf -")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    result
        .stdout
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn ordered_lists_default_to_one() {
    assert_eq!(
        rendered_text("<ol><li>Alpha</li><li>Beta</li></ol>"),
        "1. Alpha 2. Beta"
    );
}

#[test]
fn ordered_lists_honor_explicit_start() {
    // Recorded wkhtmltopdf 0.12.6 (patched Qt), read with MuPDF 1.28.6.
    assert_eq!(
        rendered_text(
            r#"<!doctype html><html><head><meta charset="utf-8"><title>Audit Title</title></head><body><ol start="7"><li>Alpha</li><li>Beta</li></ol></body></html>"#
        ),
        "7. Alpha 8. Beta"
    );
}

#[test]
fn ordered_list_starts_accept_signed_integers_and_default_invalid_values() {
    for (start, expected) in [
        ("0", "0. Alpha 1. Beta"),
        ("-2", "-2. Alpha -1. Beta"),
        (" +7 ", "7. Alpha 8. Beta"),
        (" \t\n\r\u{c}+007tail", "7. Alpha 8. Beta"),
        ("-2.9", "-2. Alpha -1. Beta"),
        ("", "1. Alpha 2. Beta"),
        ("+", "1. Alpha 2. Beta"),
        ("\u{a0}7", "1. Alpha 2. Beta"),
        ("invalid", "1. Alpha 2. Beta"),
        ("999999999999999999999999999999", "1. Alpha 2. Beta"),
    ] {
        assert_eq!(
            rendered_text(&format!(
                r#"<ol start="{start}"><li>Alpha</li><li>Beta</li></ol>"#
            )),
            expected,
            "start={start:?}"
        );
    }
}

#[test]
fn nested_lists_keep_independent_counters_and_surrounding_text() {
    assert_eq!(
        rendered_text(
            r#"<ol start="7"><li>Alpha<ol start="3"><li>Nested</li><li>Next</li></ol>Tail<ul><li>Bullet</li></ul></li><li>Beta<ol><li>Default</li></ol></li></ol><ol><li>Fresh</li></ol>"#
        ),
        "7. Alpha 3. Nested 4. Next Tail • Bullet 8. Beta 1. Default 1. Fresh"
    );
}
