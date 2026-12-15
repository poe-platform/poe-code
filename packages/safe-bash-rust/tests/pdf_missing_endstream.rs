use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

const MISSING: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/missing-endstream/missing.pdf");
const VALID: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/missing-endstream/valid.pdf");
const READ: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/missing-endstream/read.pdf");
const LITERAL: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/missing-endstream/literal.pdf");

#[test]
fn missing_endstream_recovers_editing_inspection_and_shared_readers() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (input, recovered, text) in [
        (MISSING, true, "ORIGINAL CONTENT"),
        (VALID, false, "ORIGINAL CONTENT"),
        (READ, true, "ALPHA REPORT"),
        (LITERAL, false, "literal endstream and endobj text"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        let start = input.windows(7).position(|w| w == b"stream\n").unwrap() + 7;
        let end = if recovered {
            start
                + input[start..]
                    .windows(6)
                    .position(|w| w == b"endobj")
                    .unwrap()
        } else {
            input.windows(9).rposition(|w| w == b"endstream").unwrap()
        };
        let expected = &input[start..end];
        if input == MISSING {
            assert_eq!(expected.len(), 80);
        }
        for zero in ["", " --warning-exit-0"] {
            let result = shell
                .exec(&format!(
                    "qpdf /in.pdf --show-object=5 --raw-stream-data{zero}"
                ))
                .unwrap();
            assert_eq!(
                result.exit_code,
                if recovered && zero.is_empty() { 3 } else { 0 },
                "{result:?}"
            );
            assert_eq!(result.stdout.as_bytes(), expected);
            assert_eq!(result.stderr.contains("Recovered stream length"), recovered);
            assert!(!result.used_typescript_bridge);
            for command in [
                format!("qpdf /in.pdf /out.pdf{zero}"),
                format!("qpdf /in.pdf --pages . 1 -- /out.pdf{zero}"),
                "pdftk /in.pdf cat output /out.pdf".into(),
            ] {
                let result = shell.exec(&command).unwrap();
                assert_eq!(
                    result.exit_code,
                    if recovered && zero.is_empty() && command.starts_with("qpdf") {
                        3
                    } else {
                        0
                    },
                    "{command}: {result:?}"
                );
                let check = shell.exec("qpdf /out.pdf --check").unwrap();
                assert_eq!(
                    (check.exit_code, check.stderr.as_str()),
                    (0, ""),
                    "{check:?}"
                );
                let result = shell.exec("pdftotext /out.pdf -").unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert!(result.stdout.contains(text), "{result:?}");
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/reference.pdf",
                    if input == MISSING { VALID } else { input },
                    &Default::default(),
                ))
                .unwrap();
                for source in ["reference", "out"] {
                    let result = shell
                        .exec(&format!(
                            "pdftoppm -scale-to 32 -singlefile /{source}.pdf /{source}"
                        ))
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/reference.ppm",
                        &Default::default()
                    ))
                    .unwrap(),
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default()))
                        .unwrap(),
                    "{command} changed page appearance"
                );
            }
        }
        for command in [
            "pdftotext /in.pdf -",
            "pdfinfo /in.pdf",
            "pdfimages -list /in.pdf",
            "pdftoppm -scale-to 32 /in.pdf /page",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            if command.starts_with("pdftotext") {
                assert!(result.stdout.contains(text));
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn missing_endstream_retains_input_and_destination_on_limits_or_cancellation() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [(b"/in.pdf".as_slice(), MISSING), (b"/out.pdf", b"KEEP")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let before = fs.export_entries().unwrap();
    for limits in [
        ShellLimits {
            max_memory_bytes: 0,
            ..Default::default()
        },
        ShellLimits {
            max_input_bytes: MISSING.len() - 1,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 0,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        let result = shell.exec("qpdf /in.pdf /out.pdf");
        assert!(result.is_err() || result.unwrap().exit_code == 2);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    shell.set_limits(Default::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable("qpdf /in.pdf /out.pdf", ExecOptions::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn truncated_missing_endstream_does_not_publish_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let start = MISSING.windows(7).position(|w| w == b"stream\n").unwrap() + 7;
    for input in [&MISSING[..start + 20], &MISSING[..start + 80]] {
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
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "qpdf /in.pdf /out.pdf",
            "qpdf /in.pdf --pages . 1 -- /out.pdf",
            "pdftk /in.pdf cat output /out.pdf",
        ] {
            assert_ne!(shell.exec(command).unwrap().exit_code, 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}
