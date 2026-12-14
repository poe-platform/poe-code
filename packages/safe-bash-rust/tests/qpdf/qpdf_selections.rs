use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
    vfs::stream_string_to_bytes,
};
use std::sync::Arc;

#[test]
fn primary_trailer_selection_matches_qualified_expectations() {
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/qpdf-selection-parity.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!()
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for fixture in fixtures {
        let name = text(fixture.get("name").unwrap());
        let Value::Array(args) = fixture.get("args").unwrap() else {
            panic!()
        };
        let flags = args.iter().map(text).collect::<Vec<_>>().join(" ");
        let bytes = base64_decode(&text(fixture.get("pdf").unwrap())).unwrap();
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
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
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("qpdf {flags}")).unwrap();
        // Native overrides are qualified against QPDF 12.4.2.
        let report = fixture.get("native").unwrap_or(&fixture);
        let Value::Number(status) = report.get("status").unwrap() else {
            panic!()
        };
        let expected = (
            *status as i32,
            text(report.get("stderr").unwrap()),
            base64_decode(&text(report.get("stdout").unwrap())).unwrap(),
        );
        let actual = (
            result.exit_code,
            result.stderr,
            stream_string_to_bytes(&result.stdout),
        );
        if actual != expected {
            failures.push(format!("{name}/{flags}: {actual:?} != {expected:?}"));
        }
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
        if *status != 2.0 && let Some(Value::Number(pages)) = fixture.get("outputPages") {
            let output = shell.exec("qpdf out.pdf --show-npages").unwrap();
            assert_eq!(
                (output.exit_code, output.stdout, output.stderr),
                (0, format!("{pages}\n"), String::new())
            );
        }
        if *status == 2.0 {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
        if flags == "in.pdf --show-npages" && name != "zeroPages" {
            let result = shell.exec("pdfinfo in.pdf").unwrap();
            assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
            assert!(
                result.stdout.contains("Pages:           1\n"),
                "{name}: {}",
                result.stdout
            );
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn dangling_final_root_recovers_for_count_and_copy_like_native_qpdf() {
    // Native QPDF 11.9.0/12.4.2: exit 3 for recovery, exit 0 for the repaired copy.
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/qpdf-selection-parity.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let fixture = fixtures
        .iter()
        .find(|fixture| {
            fixture.get("name") == Some(&Value::String("missing".encode_utf16().collect()))
        })
        .unwrap();
    let Value::String(pdf) = fixture.get("pdf").unwrap() else {
        panic!()
    };
    let bytes = base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &bytes,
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
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, stdout) in [
        ("qpdf in.pdf --show-npages", "1\n"),
        ("qpdf in.pdf out.pdf", ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 3, "{}", result.stderr);
        assert_eq!(result.stdout, stdout);
        assert!(
            result
                .stderr
                .contains("cross-reference table")
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
    }
    let result = shell.exec("qpdf out.pdf --show-npages").unwrap();
    assert_eq!(
        (result.exit_code, result.stdout, result.stderr),
        (0, "1\n".into(), String::new())
    );
}

#[test]
fn secondary_numeric_root_preserves_input_errors_and_valid_controls() {
    for (kind, original) in [
        (
            "strict",
            include_bytes!("../fixtures/qpdf-numeric-root-strict.pdf").as_slice(),
        ),
        (
            "recovered",
            include_bytes!("../fixtures/qpdf-numeric-root-recovered.pdf").as_slice(),
        ),
    ] {
        for valid in [false, true] {
            let bytes = if valid {
                String::from_utf8(original.to_vec())
                    .unwrap()
                    .replace("/Root 9 0 R", "/Root 1 0 R")
                    .into_bytes()
            } else {
                original.to_vec()
            };
            let fs = Arc::new(MemoryVfs::new());
            for (path, content) in [
                (b"/in.pdf".as_slice(), bytes.as_slice()),
                (b"/out.pdf", b"KEEP"),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    content,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec("qpdf --empty --pages in.pdf 1 -- out.pdf")
                .unwrap();
            assert_eq!(
                result.exit_code,
                if valid {
                    if kind == "recovered" { 3 } else { 0 }
                } else {
                    2
                },
                "{kind}/{valid}: {}",
                result.stderr
            );
            assert!(!result.used_typescript_bridge);
            assert!(result.stdout.is_empty());
            assert!(!result.stderr.contains("internal error"));
            assert_eq!(
                result.stderr.contains("operation succeeded"),
                valid && kind == "recovered"
            );
            assert_eq!(
                result.stderr.contains("WARNING: in.pdf"),
                kind == "recovered"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                bytes
            );
            if valid {
                let pages = shell.exec("qpdf out.pdf --show-npages").unwrap();
                assert_eq!(
                    (pages.exit_code, pages.stdout, pages.stderr),
                    (0, "1\n".into(), String::new())
                );
            } else {
                assert!(
                    result
                        .stderr
                        .ends_with("qpdf: in.pdf: unable to find /Root dictionary\n"),
                    "{}",
                    result.stderr
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
            }
        }
    }
}
