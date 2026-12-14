use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ordered_text_coalesces_coincident_glyphs_and_raw_preserves_source_runs() {
    // Recorded Poppler/TypeScript/PDFium agreement: identical overlays yield
    // one word in ordered modes, while raw retains both source runs.
    let cases: &[(&str, &[u8], usize, usize)] = &[
        (
            "flat",
            include_bytes!("fixtures/pdf-coincident-text/flat-repeat.pdf"),
            1,
            2,
        ),
        (
            "form",
            include_bytes!("fixtures/pdf-coincident-text/form-repeat.pdf"),
            1,
            2,
        ),
        (
            "paint-clip",
            include_bytes!("fixtures/pdf-coincident-text/paint-clip.pdf"),
            1,
            2,
        ),
        (
            "corpus",
            include_bytes!("../../pdf-ast/src/fixtures/overlapping-forms-duplicate.pdf"),
            1,
            2,
        ),
        (
            "single",
            include_bytes!("fixtures/pdf-coincident-text/single.pdf"),
            1,
            1,
        ),
        (
            "invisible",
            include_bytes!("fixtures/pdf-coincident-text/invisible-only.pdf"),
            1,
            1,
        ),
        (
            "clip-only",
            include_bytes!("fixtures/pdf-coincident-text/clip-only.pdf"),
            1,
            1,
        ),
        (
            "distinct-position",
            include_bytes!("fixtures/pdf-coincident-text/offset-distinct.pdf"),
            2,
            2,
        ),
    ];
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut failures = Vec::new();
    for &(name, bytes, ordered, raw) in cases {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        for mode in ["", "-layout", "-bbox", "-bbox-layout", "-tsv", "-raw"] {
            let result = shell
                .exec(&format!("pdftotext {mode} -nopgbrk /input.pdf -"))
                .unwrap();
            let expected = if mode == "-raw" { raw } else { ordered };
            if result.exit_code != 0
                || !result.stderr.is_empty()
                || result.stdout.matches("Potato").count() != expected
                || result.stdout.contains("PPoottaattoo")
            {
                failures.push(format!(
                    "{name}/{mode}: expected {expected} words: {result:?}"
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn coincident_positions_do_not_suppress_different_text() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        include_bytes!("fixtures/pdf-coincident-text/different-text.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for mode in ["", "-layout", "-raw"] {
        let result = shell
            .exec(&format!("pdftotext {mode} -nopgbrk /input.pdf -"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
        let mut letters: Vec<_> = result
            .stdout
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        letters.sort_unstable();
        let mut expected: Vec<_> = "PotatoTomato".chars().collect();
        expected.sort_unstable();
        assert_eq!(letters, expected, "{mode}: {result:?}");
    }
}
