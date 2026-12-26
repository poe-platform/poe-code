use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{collections::HashMap, sync::Arc};

fn text_runs(html: &str, flags: &str) -> Vec<(String, bool)> {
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
        .exec(&format!("wkhtmltopdf {flags} /input.html /output.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let pdf = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/output.pdf",
        &Default::default(),
    ))
    .unwrap();
    let objects = String::from_utf8_lossy(&pdf);
    let fonts: HashMap<_, _> = objects
        .lines()
        .filter(|line| {
            line.starts_with("/F")
                && line.as_bytes().get(2).is_some_and(u8::is_ascii_digit)
                && line.ends_with(" 0 R")
        })
        .map(|line| {
            let mut fields = line.split_whitespace();
            let name = fields.next().unwrap();
            let id = fields.next().unwrap();
            let object = objects.split_once(&format!("\n{id} 0 obj\n")).unwrap().1;
            let family = object.split_once("/BaseFont /").unwrap().1;
            (
                name,
                family.split_whitespace().next().unwrap().contains("Bold"),
            )
        })
        .collect();
    let start = pdf.windows(7).position(|b| b == b"stream\n").unwrap() + 7;
    let (stream, _) = safe_bash_rust::commands::codecs::inflate_raw(&pdf[start + 2..]).unwrap();
    let stream = String::from_utf8(stream).unwrap();
    let mut bold = false;
    let mut runs = Vec::new();
    for line in stream.lines() {
        if let Some(font) = line.strip_suffix(" Tf") {
            bold = fonts[font.split_whitespace().next().unwrap()];
        }
        if let Some(text) = line.strip_prefix('(').and_then(|s| s.strip_suffix(") Tj")) {
            runs.push((text.to_owned(), bold));
        }
    }
    runs
}

#[test]
fn inline_b_preserves_recorded_font_roles_and_plain_neighbors() {
    // Original wkhtmltopdf 0.12.6 (patched Qt), read by MuPDF 1.28.6:
    // Plain = NimbusSans-Regular, Bold = NimbusSans-Bold. Compare font roles,
    // excluding installed font substitution and Qt line metrics.
    assert_eq!(
        text_runs(
            r#"<!doctype html><html><head><meta charset="utf-8"><title>Audit Title</title></head><body><p>Plain <b>Bold</b> Plain</p></body></html>"#,
            "",
        ),
        [
            ("Plain ".into(), false),
            ("Bold".into(), true),
            (" Plain".into(), false)
        ]
    );
}

#[test]
fn bold_inherits_through_nested_elements_and_restores_across_blocks() {
    let runs = text_runs(
        r#"<h1>Heading <b>Bold</b> Heading</h1><p>Before <b>Bold <span style="color:red;font-size:24px">Nested</span> <b>Inner</b> Restored</b> After</p><p>Plain</p>"#,
        "",
    );
    let words: Vec<_> = runs
        .iter()
        .flat_map(|(text, bold)| text.split_whitespace().map(move |word| (word, *bold)))
        .collect();
    assert_eq!(
        words,
        [
            ("Heading", true),
            ("Bold", true),
            ("Heading", true),
            ("Before", false),
            ("Bold", true),
            ("Nested", true),
            ("Inner", true),
            ("Restored", true),
            ("After", false),
            ("Plain", false),
        ]
    );
}

#[test]
fn bold_boundaries_inside_words_preserve_spacing_and_wrapped_runs() {
    assert_eq!(
        text_runs(
            "<p>Be<b>fore</b>   <b>Bold Words Wrap</b><br>After</p>",
            "--page-width 45mm"
        ),
        [
            ("Be".into(), false),
            ("fore".into(), true),
            (" ".into(), false),
            ("Bold".into(), true),
            ("Words Wrap".into(), true),
            ("After".into(), false),
        ]
    );
}
