use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const INPUT: &[u8] = include_bytes!("fixtures/pdfseparate-range.pdf");

fn shell() -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn oversized_last_page_publishes_valid_pages_before_reporting_first_missing_page() {
    for last in ["5", "2147483647"] {
        let (fs, mut shell) = shell();
        let result = shell
            .exec(&format!("pdfseparate -l {last} /a.pdf /split-%d.pdf"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (99, "", "Internal Error: Illegal pageNo: 4(3)\n")
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("ls -1 /").unwrap().stdout,
            "a.pdf\ndev\nsplit-1.pdf\nsplit-2.pdf\nsplit-3.pdf\n"
        );
        for (page, text, width, rotation) in [
            (1, "Alpha", 300, 0),
            (2, "Beta", 330, 90),
            (3, "Gamma", 360, 180),
        ] {
            let checked = shell
                .exec(&format!("qpdf /split-{page}.pdf --check"))
                .unwrap();
            assert_eq!(checked.exit_code, 0, "{checked:?}");
            let extracted = shell
                .exec(&format!("pdftotext /split-{page}.pdf -"))
                .unwrap();
            assert_eq!(extracted.exit_code, 0, "{extracted:?}");
            assert_eq!(extracted.stdout.trim(), text);
            let info = shell
                .exec(&format!("pdfinfo -box /split-{page}.pdf"))
                .unwrap();
            assert_eq!(info.exit_code, 0, "{info:?}");
            assert!(
                info.stdout
                    .lines()
                    .any(|line| line.starts_with("Pages:") && line.ends_with('1')),
                "{info:?}"
            );
            assert!(
                info.stdout
                    .lines()
                    .any(|line| line.starts_with("Page rot:")
                        && line.ends_with(&rotation.to_string())),
                "{info:?}"
            );
            assert!(
                info.stdout.lines().any(|line| line.starts_with("MediaBox:")
                    && line.split_whitespace().collect::<Vec<_>>()
                        == [
                            "MediaBox:",
                            "0.00",
                            "0.00",
                            &format!("{width}.00"),
                            "200.00"
                        ]),
                "{info:?}"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.pdf", &Default::default())).unwrap(),
            INPUT
        );
    }
}

#[test]
fn reversed_ranges_and_invalid_templates_publish_nothing() {
    for (args, error) in [
        (
            "-f 3 -l 2 /a.pdf /split-%d.pdf",
            "Command Line Error: Wrong page range given: the first page (3) can not be after the last page (2).\n",
        ),
        (
            "-l 5 /a.pdf /split.pdf",
            "Error: '/split.pdf' must contain '%d' if more than one page should be extracted\n",
        ),
        (
            "-f 3 -l 5 /a.pdf /split.pdf",
            "Error: '/split.pdf' must contain '%d' if more than one page should be extracted\n",
        ),
    ] {
        let (_, mut shell) = shell();
        let result = shell.exec(&format!("pdfseparate {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (99, "", error)
        );
        assert_eq!(shell.exec("ls -1 /").unwrap().stdout, "a.pdf\ndev\n");
    }
}

#[test]
fn duplicate_number_patterns_preserve_destinations_and_publish_nothing() {
    for (pattern, destination) in [
        ("/split-%d-%d.pdf", "/split-1-%d.pdf"),
        ("/split-%03d-%02d.pdf", "/split-001-%02d.pdf"),
        ("/split-%%-%d-%%%d.pdf", "/split-%-1-%%d.pdf"),
    ] {
        for selection in ["", "-f 1 -l 1"] {
            let (fs, mut shell) = shell();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                destination.as_bytes(),
                b"destination sentinel",
                &Default::default(),
            ))
            .unwrap();
            let before = shell.exec("ls -1 /").unwrap().stdout;
            let result = shell
                .exec(&format!("pdfseparate {selection} /a.pdf {pattern}"))
                .unwrap();
            assert_eq!(result.exit_code, 99, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!("Syntax Error: '{pattern}' can only contain one '%d' pattern.\n")
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("ls -1 /").unwrap().stdout, before);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    destination.as_bytes(),
                    &Default::default(),
                ))
                .unwrap(),
                b"destination sentinel"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.pdf", &Default::default()))
                    .unwrap(),
                INPUT
            );
        }
    }
}

#[test]
fn valid_number_patterns_and_single_page_literals_remain_supported() {
    for (selection, pattern, outputs) in [
        (
            "",
            "/split-%d.pdf",
            vec!["split-1.pdf", "split-2.pdf", "split-3.pdf"],
        ),
        (
            "",
            "/split-%03d.pdf",
            vec!["split-001.pdf", "split-002.pdf", "split-003.pdf"],
        ),
        (
            "",
            "/split-%%d-%d-%%d.pdf",
            vec![
                "split-%d-1-%d.pdf",
                "split-%d-2-%d.pdf",
                "split-%d-3-%d.pdf",
            ],
        ),
        (
            "",
            "/split-%%%d.pdf",
            vec!["split-%1.pdf", "split-%2.pdf", "split-%3.pdf"],
        ),
        ("-f 2 -l 2", "/literal.pdf", vec!["literal.pdf"]),
        ("-f 2 -l 2", "/literal-%%d.pdf", vec!["literal-%d.pdf"]),
    ] {
        let (_, mut shell) = shell();
        let result = shell
            .exec(&format!("pdfseparate {selection} /a.pdf {pattern}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec("ls -1 /").unwrap().stdout,
            format!("a.pdf\ndev\n{}\n", outputs.join("\n"))
        );
        for output in outputs {
            let result = shell.exec(&format!("pdfinfo /{output}")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(
                result
                    .stdout
                    .lines()
                    .any(|line| { line.split_whitespace().collect::<Vec<_>>() == ["Pages:", "1"] }),
                "{result:?}"
            );
        }
    }
}

#[test]
fn oversized_selection_respects_output_quota_before_publication() {
    let (_, mut shell) = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 1800,
        ..Default::default()
    });
    let result = shell.exec("pdfseparate -l 5 /a.pdf /split-%d.pdf").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(!result.stderr.contains("Illegal pageNo"), "{result:?}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("ls -1 /").unwrap().stdout, "a.pdf\ndev\n");
}

#[test]
fn cancelled_selection_publishes_nothing() {
    let (_, mut shell) = shell();
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "pdfseparate -l 5 /a.pdf /split-%d.pdf",
                Default::default(),
                token
            )
            .is_err()
    );
    assert_eq!(shell.exec("ls -1 /").unwrap().stdout, "a.pdf\ndev\n");
}
