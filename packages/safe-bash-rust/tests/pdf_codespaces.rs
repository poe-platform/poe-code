use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bounded_and_multiple_tounicode_codespaces_match_recorded_text() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let cases: &[(&str, &[u8], &[u8])] = &[
        // Recorded Poppler 24.02 output; PDFium also extracts XYZ for both.
        (
            "simple-consistent",
            include_bytes!("fixtures/pdf-codespaces/simple-consistent.pdf"),
            b"XYZ\n",
        ),
        (
            "simple-width-mismatch",
            include_bytes!("fixtures/pdf-codespaces/simple-inconsistent.pdf"),
            b"XYZ\n",
        ),
        (
            "full",
            include_bytes!("fixtures/pdf-codespaces/codespace-full.pdf"),
            b"XYZ\n",
        ),
        (
            "bounded",
            include_bytes!("fixtures/pdf-codespaces/codespace-bounded.pdf"),
            b"XYZ\n",
        ),
        (
            "nonzero",
            include_bytes!("fixtures/pdf-codespaces/codespace-nonzero.pdf"),
            b"XYZ\n",
        ),
        (
            "multiple",
            include_bytes!("fixtures/pdf-codespaces/codespace-multiple.pdf"),
            b"XYZ\n",
        ),
        (
            "cid-full",
            include_bytes!("fixtures/pdf-codespaces/codespace-corpus49-full.pdf"),
            b"t\n",
        ),
        (
            "cid-bounded",
            include_bytes!("fixtures/pdf-codespaces/codespace-corpus49.pdf"),
            b"t\n",
        ),
    ];
    let mut failures = Vec::new();
    for &(name, pdf, expected) in cases {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            pdf,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("pdftotext -layout -nopgbrk /input.pdf /output.txt")
            .unwrap();
        let output = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.txt",
            &Default::default(),
        ))
        .unwrap();
        if result.exit_code != 0
            || !result.stdout.is_empty()
            || !result.stderr.is_empty()
            || output != expected
        {
            failures.push(format!("{name}: {result:?}, output={output:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn invalid_codespaces_preserve_existing_output() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let original = include_bytes!("fixtures/pdf-codespaces/codespace-full.pdf");
    for replacement in [b"<42> <7F>", b"<00> <42>", b"<80> <20>"] {
        let mut pdf = original.to_vec();
        let at = pdf
            .windows(9)
            .position(|bytes| bytes == b"<00> <FF>")
            .unwrap();
        pdf[at..at + 9].copy_from_slice(replacement);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &pdf,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("pdftotext -layout -nopgbrk /input.pdf /output.txt")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{replacement:?}");
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.txt",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
    }
}
