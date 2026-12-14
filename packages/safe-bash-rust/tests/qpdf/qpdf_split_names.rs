use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn qpdf_empty_split_groups_default_to_one_page() {
    let input = include_bytes!("../fixtures/qpdf-rewrite.pdf");
    for options in [
        "--split-pages=",
        "--split-pages --split-pages=",
        "--split-pages",
        "--split-pages=1",
        "--split-pages=0 --split-pages=",
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("qpdf in.pdf {options} out.pdf"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{options}"
        );
        assert!(!result.used_typescript_bridge);
        let mut names = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(
            names,
            [
                b"dev".to_vec(),
                b"in.pdf".to_vec(),
                b"out-1.pdf".to_vec(),
                b"out-2.pdf".to_vec()
            ],
            "{options}"
        );
        let original = shell
            .exec("qpdf in.pdf --show-object=6 --filtered-stream-data")
            .unwrap();
        assert_eq!((original.exit_code, original.stderr.as_str()), (0, ""));
        assert!(!original.stdout.is_empty());
        for page in 1..=2 {
            let file = format!("out-{page}.pdf");
            let count = shell.exec(&format!("qpdf {file} --show-npages")).unwrap();
            assert_eq!(
                (
                    count.exit_code,
                    count.stdout.as_str(),
                    count.stderr.as_str()
                ),
                (0, "1\n", "")
            );
            let check = shell.exec(&format!("qpdf {file} --check")).unwrap();
            assert_eq!((check.exit_code, check.stderr.as_str()), (0, ""));
            let listing = shell.exec(&format!("qpdf {file} --show-pages")).unwrap();
            assert_eq!((listing.exit_code, listing.stderr.as_str()), (0, ""));
            let mut content = String::new();
            for line in listing.stdout.lines().skip(2) {
                let object = line.split_whitespace().next().unwrap();
                let decoded = shell
                    .exec(&format!(
                        "qpdf {file} --show-object={object} --filtered-stream-data"
                    ))
                    .unwrap();
                assert_eq!((decoded.exit_code, decoded.stderr.as_str()), (0, ""));
                content.push_str(&decoded.stdout);
            }
            assert_eq!(
                content,
                if page == 1 {
                    original.stdout.as_str()
                } else {
                    ""
                }
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn qpdf_zero_and_nonnumeric_split_groups_preserve_existing_split_files() {
    let input = include_bytes!("../fixtures/qpdf-rewrite.pdf");
    for group in ["0", "-0", "junk", "+", "\u{85}2", "0x10"] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out-1.pdf",
            b"existing split",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "qpdf in.pdf --split-pages '--split-pages={group}' out.pdf"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{group}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/out-1.pdf",
                &Default::default()
            ))
            .unwrap(),
            b"existing split"
        );
        // Disabling splitting still rewrites the PDF, so compare its semantics.
        let pages = shell.exec("qpdf out.pdf --show-npages").unwrap();
        assert_eq!(
            (
                pages.exit_code,
                pages.stdout.as_str(),
                pages.stderr.as_str()
            ),
            (0, "2\n", ""),
            "{group}"
        );
        assert!(!pages.used_typescript_bridge);
        let check = shell.exec("qpdf out.pdf --check").unwrap();
        assert_eq!((check.exit_code, check.stderr.as_str()), (0, ""), "{group}");
        assert!(
            check
                .stdout
                .contains("No syntax or stream encoding errors found")
        );
        assert!(!check.used_typescript_bridge);
        // The fixture's first page references stream 6; its second page is blank.
        for option in ["--show-pages", "--show-object=6 --filtered-stream-data"] {
            let expected = shell.exec(&format!("qpdf in.pdf {option}")).unwrap();
            let actual = shell.exec(&format!("qpdf out.pdf {option}")).unwrap();
            assert_eq!(
                (expected.exit_code, expected.stderr.as_str()),
                (0, ""),
                "{group}: {option}"
            );
            assert_eq!(
                (
                    actual.exit_code,
                    actual.stdout.as_str(),
                    actual.stderr.as_str()
                ),
                (0, expected.stdout.as_str(), ""),
                "{group}: {option}"
            );
            assert!(!expected.used_typescript_bridge);
            assert!(!actual.used_typescript_bridge);
        }
        assert!(!stat_fuse_path(&fs.fuse(), b"/out-2.pdf", &Default::default()).is_ok());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn qpdf_negative_split_groups_fail_before_inspection_or_output() {
    let input = include_bytes!("../fixtures/qpdf-rewrite.pdf");
    let overflow = format!("-{}", "9".repeat(400));
    for (group, number) in [
        ("-1", "-1"),
        ("-1junk", "-1"),
        ("-2147483648", "-2147483648"),
        ("-2147483649", "-2147483649"),
        ("-9223372036854775809", "-9223372036854776000"),
        ("-1000000000000000000000", "-1e+21"),
        (overflow.as_str(), "-Infinity"),
    ] {
        for tail in [
            "out.pdf",
            "--show-npages",
            "--split-pages=2 out.pdf",
            "--split-pages=0 --replace-input",
        ] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                input,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.pdf",
                b"existing output",
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out-1.pdf",
                b"existing split",
                &Default::default(),
            ))
            .unwrap();
            let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec(&format!("qpdf in.pdf '--split-pages={group}' {tail}"))
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (2, ""),
                "{group}: {tail}"
            );
            assert_eq!(
                result.stderr,
                format!(
                    "qpdf: integer out of range converting {number} from a 4-byte signed type to a 8-byte unsigned type\n"
                )
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"existing output"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/out-1.pdf",
                    &Default::default()
                ))
                .unwrap(),
                b"existing split"
            );
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                    .unwrap()
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect::<Vec<_>>(),
                before
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn qpdf_split_names_use_literal_percent_d_without_changing_extensions() {
    for (template, first, last) in [
        ("out-%02d.pdf", "out-%02d-1-2.pdf", "out-%02d-3-3.pdf"),
        ("out-%%d.pdf", "out-%1-2.pdf", "out-%3-3.pdf"),
        ("out-%%-%d-%d.pdf", "out-%%-1-2-%d.pdf", "out-%%-3-3-%d.pdf"),
        ("out.PDF", "out-1-2.PDF", "out-3-3.PDF"),
        ("out", "out-1-2", "out-3-3"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.html",
            b"<p>content</p>",
            &Default::default(),
        ))
        .unwrap();
        let mut sh = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let source = sh
            .exec("wkhtmltopdf /in.html /in.html /in.html /in.pdf")
            .unwrap();
        assert_eq!(source.exit_code, 0, "{source:?}");
        let original =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap();
        let result = sh
            .exec(&format!("qpdf /in.pdf --split-pages=2 /{template}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{template}"
        );
        for (file, pages) in [(first, "2\n"), (last, "1\n")] {
            let check = sh.exec(&format!("qpdf /{file} --show-npages")).unwrap();
            assert_eq!(
                (
                    check.exit_code,
                    check.stdout.as_str(),
                    check.stderr.as_str()
                ),
                (0, pages, ""),
                "{file}"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            original
        );
        let mut names = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        names.sort();
        let mut expected = vec![
            "dev".to_owned(),
            "in.html".to_owned(),
            "in.pdf".to_owned(),
            first.to_owned(),
            last.to_owned(),
        ];
        expected.sort();
        assert_eq!(
            names,
            expected
                .into_iter()
                .map(String::into_bytes)
                .collect::<Vec<_>>()
        );
    }
}
