use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn split_destinations_follow_effective_mode_without_publishing_on_error() {
    let input = include_bytes!("fixtures/qpdf-rewrite.pdf");
    for selection in ["", "--pages . 2,1,1,2,1,2,1,2,1,2 --"] {
        for target in ["-", "--replace-input"] {
            for (options, active) in [
                ("--split-pages=2", true),
                ("--split-pages", true),
                ("--split-pages=0 --split-pages=2junk", true),
                ("", false),
                ("--split-pages=0", false),
                ("--split-pages=2 --split-pages=0", false),
            ] {
                let fs = Arc::new(MemoryVfs::new());
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                for (name, bytes) in [
                    ("/in.pdf", input.as_slice()),
                    ("/--1-2", b"KEEP"),
                    ("/in-1-2.pdf", b"KEEP"),
                    ("/unrelated", b"KEEP"),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        name.as_bytes(),
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
                let command = format!("qpdf in.pdf {selection} {options} {target}");
                let result = shell.exec(&command).unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    result.exit_code,
                    if active { 2 } else { 0 },
                    "{command}: {result:?}"
                );
                if active {
                    assert_eq!(result.stdout, "", "{command}");
                    assert_eq!(
                        result.stderr,
                        if target == "-" {
                            "qpdf: --split-pages may not be used when writing to standard output\n"
                        } else {
                            "qpdf: --split-pages may not be used with --replace-input\n"
                        },
                        "{command}"
                    );
                } else {
                    assert_eq!(result.stderr, "", "{command}");
                    let count = if target == "-" {
                        assert!(result.stdout.starts_with("%PDF-"), "{command}");
                        shell
                            .exec(&format!("{command} | qpdf - --show-npages"))
                            .unwrap()
                    } else {
                        assert_eq!(result.stdout, "", "{command}");
                        shell.exec("qpdf in.pdf --show-npages").unwrap()
                    };
                    assert_eq!(
                        (
                            count.exit_code,
                            count.stdout.as_str(),
                            count.stderr.as_str()
                        ),
                        (0, if selection.is_empty() { "2\n" } else { "10\n" }, ""),
                        "{command}"
                    );
                }
                if active || target == "-" {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/in.pdf",
                            &Default::default()
                        ))
                        .unwrap(),
                        input
                    );
                }
                for name in [b"/--1-2".as_slice(), b"/in-1-2.pdf", b"/unrelated"] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), name, &Default::default()))
                            .unwrap(),
                        b"KEEP"
                    );
                }
                let after = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
                assert_eq!(
                    after.iter().map(|entry| &entry.name).collect::<Vec<_>>(),
                    before.iter().map(|entry| &entry.name).collect::<Vec<_>>(),
                    "{command}"
                );
            }
        }
    }
}

#[test]
fn valid_split_groups_keep_duplicate_selections_and_padded_names() {
    let input = include_bytes!("fixtures/qpdf-rewrite.pdf");
    for (selection, expected) in [
        ("", vec!["out-1-2.pdf"]),
        (
            "--pages . 2,1,1,2,1,2,1,2,1,2 --",
            vec![
                "out-01-02.pdf",
                "out-03-04.pdf",
                "out-05-06.pdf",
                "out-07-08.pdf",
                "out-09-10.pdf",
            ],
        ),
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
            .exec(&format!("qpdf in.pdf {selection} --split-pages=2 out.pdf"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert!(!result.used_typescript_bridge);
        let mut names = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .into_iter()
            .map(|entry| String::from_utf8(entry.name).unwrap())
            .collect::<Vec<_>>();
        names.sort();
        let mut expected_names = vec!["dev", "in.pdf"];
        expected_names.extend(&expected);
        assert_eq!(names, expected_names);
        for name in expected {
            let pages = shell.exec(&format!("qpdf {name} --show-npages")).unwrap();
            assert_eq!(
                (
                    pages.exit_code,
                    pages.stdout.as_str(),
                    pages.stderr.as_str()
                ),
                (0, "2\n", "")
            );
            let check = shell.exec(&format!("qpdf {name} --check")).unwrap();
            assert_eq!((check.exit_code, check.stderr.as_str()), (0, ""));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}
