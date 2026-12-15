use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn omitted_ranges_recognize_readable_sources_without_extension_rules() {
    let a = include_bytes!("../../safe-bash-command-qpdf/src/fixtures/omitted-ranges/a.pdf");
    let b = include_bytes!("../../safe-bash-command-qpdf/src/fixtures/omitted-ranges/b.pdf");
    // Page identities recorded from QPDF 12.4.3 for omitted and explicit ranges.
    let expected = "A PAGE 1 A PAGE 2 A PAGE 3 A PAGE 4 A PAGE 5 B PAGE 1 B PAGE 2 B PAGE 3";
    for (specs, pages, error) in [
        ("a.pdf b.pdf", Some(expected), ""),
        ("a.pdf B.PDF", Some(expected), ""),
        ("a.pdf chapter", Some(expected), ""),
        ("a.pdf 1-z b.pdf 1-z", Some(expected), ""),
        ("a.pdf 1-z B.PDF 1-z", Some(expected), ""),
        ("a.pdf 1-z chapter 1-z", Some(expected), ""),
        (
            "b.pdf .",
            Some("B PAGE 1 B PAGE 2 B PAGE 3 A PAGE 1 A PAGE 2 A PAGE 3 A PAGE 4 A PAGE 5"),
            "",
        ),
        ("a.pdf 1-foo", None, "invalid range syntax"),
        ("a.pdf missing", None, "invalid range syntax"),
        ("a.pdf 1-z missing", None, "cannot open missing"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let inputs = [
            ("a.pdf", a.as_slice()),
            ("b.pdf", b.as_slice()),
            ("B.PDF", b.as_slice()),
            ("chapter", b.as_slice()),
        ];
        for (name, bytes) in inputs.into_iter().chain([("out.pdf", b"KEEP".as_slice())]) {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{name}").as_bytes(),
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(mkdir_fuse_path(
            &fs.fuse(),
            b"/scratch",
            &Default::default(),
        ))
        .unwrap();
        let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "TMPDIR=/scratch qpdf a.pdf --pages {specs} -- out.pdf"
            ))
            .unwrap();
        assert_eq!(
            result.exit_code,
            if pages.is_some() { 0 } else { 2 },
            "{specs}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, "");
        if let Some(pages) = pages {
            assert_eq!(result.stderr, "");
            let text = shell.exec("pdftotext out.pdf -").unwrap();
            assert_eq!(text.exit_code, 0, "{}", text.stderr);
            assert_eq!(
                text.stdout.split_whitespace().collect::<Vec<_>>().join(" "),
                pages,
                "{specs}"
            );
        } else {
            assert!(result.stderr.contains(error), "{}", result.stderr);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
        for (name, bytes) in inputs {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/{name}").as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                bytes
            );
        }
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
            before
        );
        assert!(
            read_fuse_directory(&fs.fuse(), b"/scratch", &Default::default())
                .unwrap()
                .is_empty()
        );
    }
}
