use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn non_linearized_checks_do_not_recover_unrelated_content_streams() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::commands::archive::base64_decode;
    let fixture = json::parse(include_bytes!("../fixtures/stream-recovery.json"), Default::default()).unwrap();
    let Value::String(encoded) = fixture.get("cases").unwrap().get("short").unwrap().get("pdf").unwrap() else { panic!() };
    let original = base64_decode(&String::from_utf16(encoded).unwrap()).unwrap();
    let length = original.windows(b"/Length 1".len()).position(|bytes| bytes == b"/Length 1").unwrap() + b"/Length ".len();
    // QPDF 12.4.2 accepts both lengths: the final newline may be outside the stream.
    for declared in *b"134" {
        let mut bytes = original.clone();
        bytes[length] = declared;
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &bytes, &Default::default())).unwrap();
        let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default() });
        for zero in ["", " --warning-exit-0"] {
            for flags in ["--check-linearization", "--show-linearization"] {
                let result = shell.exec(&format!("qpdf in.pdf {flags}{zero}")).unwrap();
                assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "in.pdf is not linearized\n", ""), "length={declared}/{flags}/{zero}");
            }
            for flags in ["--check", "--check --check-linearization", "--show-object=4 --raw-stream-data", "--check-linearization --show-object=4 --raw-stream-data"] {
                let result = shell.exec(&format!("qpdf in.pdf {flags}{zero}")).unwrap();
                let damaged = declared == b'1';
                // A combined text report and raw stream is a separate fatal routing error.
                let combined = flags.starts_with("--check-linearization --show-object");
                assert_eq!(result.exit_code, if combined { 2 } else if damaged && zero.is_empty() { 3 } else { 0 }, "{flags}/{zero}: {result:?}");
                assert_eq!(result.stderr.contains("Recovered stream length"), damaged, "{flags}/{zero}: {result:?}");
            }
        }
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), bytes);
        // A stream that cannot be recovered must not prevent this inspection either.
        let end = bytes.windows(b"endstream".len()).position(|bytes| bytes == b"endstream").unwrap();
        bytes[end] = b'x';
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &bytes, &Default::default())).unwrap();
        for flags in ["--check-linearization", "--show-linearization"] {
            let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "in.pdf is not linearized\n", ""), "unrecoverable length={declared}/{flags}");
        }
    }
}

#[test]
fn linearization_check_and_show_match_native_hint_diagnostics() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::commands::archive::base64_decode;
    let fixture = json::parse(include_bytes!("../fixtures/linearization-hints.json"), Default::default()).unwrap();
    let text = |v: &Value| { let Value::String(s) = v else { panic!() }; String::from_utf16(s).unwrap() };
    let original = base64_decode(&text(fixture.get("source").unwrap())).unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else { panic!() };
    for case in cases {
        let name = text(case.get("name").unwrap());
        let mut bytes = original.clone();
        let Value::Array(changes) = case.get("changes").unwrap() else { panic!() };
        for change in changes {
            let Value::Array(pair) = change else { panic!() };
            let (Value::Number(offset), Value::Number(value)) = (&pair[0], &pair[1]) else { panic!() };
            bytes[*offset as usize] = *value as u8;
        }
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &bytes, &Default::default())).unwrap();
        let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default() });
        let Value::Number(status) = case.get("exitCode").unwrap() else { panic!() };
        for flag in ["--check-linearization", "--show-linearization"] {
            let stderr = text(case.get(if flag == "--show-linearization" && case.get("showStderr").is_some() { "showStderr" } else { "stderr" }).unwrap());
            for zero in [false, true] {
                let result = shell.exec(&format!("qpdf in.pdf {flag}{}", if zero { " --warning-exit-0" } else { "" })).unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (if zero { 0 } else { *status as i32 }, stderr.as_str()), "{name}/{flag}/{zero}");
                if flag == "--check-linearization" {
                    assert_eq!(result.stdout, if *status == 0. { "in.pdf: no linearization errors\n" } else { "" }, "{name}");
                } else { assert!(result.stdout.starts_with("in.pdf: linearization data:\n"), "{name}"); }
            }
        }
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), bytes);
    }
}

#[test]
fn linearization_check_is_distinct_from_show_and_general_check() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/linearized.pdf"), &Default::default())).unwrap();
    let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default() });
    for flags in ["--check-linearization", "--check-linearization --show-linearization", "--show-linearization --check-linearization", "--check --check-linearization"] {
        let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{flags}");
        assert_eq!(result.stdout.contains("linearization data:"), flags.contains("--show-linearization"));
        assert_eq!(result.stdout.matches("in.pdf: no linearization errors\n").count(), 1);
    }
}

#[test]
fn linearization_writes_real_page_and_shared_hints_with_two_xrefs() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../fixtures/linearize-input.pdf"),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/note",
        b"note",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("qpdf in.pdf --linearize --add-attachment note -- out.pdf")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let bytes =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
    let expected = include_bytes!("../fixtures/linearize-output.pdf");
    assert_eq!(bytes.len(), expected.len());
    assert_eq!(bytes.iter().zip(expected).position(|(a, b)| a != b), None);
    let report = shell.exec("qpdf out.pdf --show-linearization").unwrap();
    assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
    assert_eq!(report.stdout, include_str!("../fixtures/linearize-report.txt"));
    let repeated = shell.exec("qpdf out.pdf --linearize again.pdf").unwrap();
    assert_eq!((repeated.exit_code, repeated.stderr.as_str()), (0, ""));
    let repeated = shell.exec("qpdf again.pdf --check-linearization").unwrap();
    assert_eq!((repeated.exit_code, repeated.stderr.as_str()), (0, ""));
    let original = shell.exec("qpdf out.pdf --json --json-stream-data=inline").unwrap();
    let repeated = shell.exec("qpdf again.pdf --json --json-stream-data=inline").unwrap();
    assert_eq!((original.exit_code, repeated.exit_code), (0, 0));
    assert_eq!(repeated.stdout, original.stdout);
}

#[test]
fn linearization_reports_existing_native_hint_tables_and_plain_documents() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.pdf",
        include_bytes!("../fixtures/linearize-output.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let report = shell.exec("qpdf out.pdf --show-linearization").unwrap();
    assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
    assert_eq!(report.stdout, include_str!("../fixtures/linearize-report.txt"));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/plain",
        include_bytes!("../fixtures/linearize-input.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let plain = shell.exec("qpdf plain --show-linearization").unwrap();
    assert_eq!(
        (
            plain.exit_code,
            plain.stdout.as_str(),
            plain.stderr.as_str()
        ),
        (0, "plain is not linearized\n", "")
    );
}

#[test]
fn linearization_preserves_requested_object_streams_in_the_remaining_section() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../fixtures/linearize-input.pdf"),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/note",
        b"note",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("qpdf in.pdf --linearize --object-streams=generate --add-attachment note -- out.pdf")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let bytes =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
    let expected = include_bytes!("../fixtures/linearize-packed.pdf");
    assert_eq!(bytes.len(), expected.len());
    assert_eq!(bytes.iter().zip(expected).position(|(a, b)| a != b), None);
    assert_eq!(
        shell.exec("qpdf out.pdf --show-npages").unwrap().stdout,
        "2\n"
    );
}

#[test]
fn linearization_reports_independent_qpdf_bit_packed_hints_and_object_placement() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/linearized.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let report = shell.exec("qpdf in.pdf --show-linearization").unwrap();
    assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
    assert_eq!(
        report.stdout,
        include_str!("../fixtures/native-linearize-report.txt")
    );
}

#[test]
fn linearization_checks_the_final_size_before_publishing_output() {
    let expected = include_bytes!("../fixtures/linearize-output.pdf");
    for limit in [expected.len() - 1, expected.len()] {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let input = include_bytes!("../fixtures/linearize-input.pdf");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/note",
            b"note",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(safe_bash_rust::budget::ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell
            .exec("qpdf in.pdf --linearize --add-attachment note -- out.pdf")
            .unwrap();
        if limit == expected.len() {
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                expected
            );
        } else {
            assert_ne!(result.exit_code, 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"original"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn linearization_assignments_use_compressed_objects_containers() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../fixtures/native-linearize-packed.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("qpdf in.pdf --show-linearization").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        include_str!("../fixtures/native-linearize-packed-report.txt")
    );
}
