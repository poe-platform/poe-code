use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
    vfs::stream_string_to_bytes,
};
use std::sync::Arc;

#[test]
fn attachment_listing_and_extraction_match_recorded_native_qpdf() {
    // QPDF 12.4.3 reports for the unchanged inspection inputs.
    let sources = json::parse(
        include_bytes!("../fixtures/attachment-inspection.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/qpdf-attachment-parity.json"),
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
        let flags = text(fixture.get("flags").unwrap());
        let source = sources.get("cases").unwrap().get(&name).unwrap();
        let bytes = base64_decode(&text(source.get("pdf").unwrap())).unwrap();
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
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
        let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
        let Value::Number(status) = fixture.get("status").unwrap() else {
            panic!()
        };
        let expected = (
            *status as i32,
            text(fixture.get("stderr").unwrap()),
            base64_decode(&text(fixture.get("stdout").unwrap())).unwrap(),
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
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn damaged_attachment_objects_warn_and_preserve_later_duplicate_keys() {
    let sources = json::parse(
        include_bytes!("../fixtures/attachment-inspection.json"),
        Default::default(),
    )
    .unwrap();
    let Value::String(source) = sources
        .get("cases")
        .unwrap()
        .get("duplicates")
        .unwrap()
        .get("pdf")
        .unwrap()
    else {
        panic!()
    };
    let mut bytes = base64_decode(&String::from_utf16(source).unwrap()).unwrap();
    let offset = bytes.windows(7).position(|b| b == b"4 0 obj").unwrap();
    bytes[offset] = b'X';
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &bytes,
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
    // QPDF 12.4.2 recovers the later duplicate and reports a warning.
    for (flags, status, stdout, ending) in [
        (
            "--list-attachments",
            3,
            "alpha -> 8,0\n",
            "qpdf: operation succeeded with warnings\n",
        ),
        (
            "--show-attachment=alpha",
            3,
            "XYZ",
            "qpdf: operation succeeded with warnings\n",
        ),
        (
            "--show-attachment=actual.bin",
            2,
            "",
            "qpdf: attachment actual.bin not found\n",
        ),
    ] {
        let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
        assert_eq!(result.exit_code, status, "{flags}: {result:?}");
        assert_eq!(result.stdout, stdout);
        assert!(result.stderr.contains("WARNING: in.pdf: file is damaged\n"));
        assert!(result.stderr.ends_with(ending));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn missing_or_nonstream_references_do_not_hide_later_duplicate_keys() {
    let sources = json::parse(
        include_bytes!("../fixtures/attachment-inspection.json"),
        Default::default(),
    )
    .unwrap();
    let Value::String(source) = sources
        .get("cases")
        .unwrap()
        .get("duplicates")
        .unwrap()
        .get("pdf")
        .unwrap()
    else {
        panic!()
    };
    let original = base64_decode(&String::from_utf16(source).unwrap()).unwrap();
    let offset = original.windows(8).position(|b| b == b"/F 4 0 R").unwrap() + 3;
    for reference in *b"390" {
        let mut bytes = original.clone();
        bytes[offset] = reference;
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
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
        for (flags, status, stdout, stderr) in [
            ("--list-attachments", 3, "alpha -> 8,0\n", "qpdf: operation succeeded with warnings\n"),
            ("--show-attachment=alpha", 3, "XYZ", "qpdf: operation succeeded with warnings\n"),
            (
                "--show-attachment=actual.bin",
                2,
                "",
                "qpdf: attachment actual.bin not found\n",
            ),
        ] {
            let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (status, stdout, format!("WARNING: in.pdf (Name/Number tree node (object 6)): attempting to repair after error: in.pdf (Name/Number tree node (object 6)): keys are not sorted in validate\n{stderr}").as_str())
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                bytes
            );
        }
    }
}

#[test]
fn verbose_attachment_metadata_matches_recorded_qpdf() {
    // QPDF 11.9.0: optional metadata absent on bare, distinct dates and aliased
    // F/UF streams on rich. Binary controls include every byte and literal PUA.
    let bytes = include_bytes!("../fixtures/qpdf-attachment-details.pdf");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        bytes,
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
    for (flags, expected) in [
        (
            "--list-attachments",
            b"bare -> 40,0\nrich -> 42,0\n".as_slice(),
        ),
        (
            "--list-attachments --verbose",
            include_bytes!("../fixtures/qpdf-attachment-details.txt").as_slice(),
        ),
        (
            "--show-attachment=bare",
            include_bytes!("../fixtures/qpdf-attachment-bare.bin").as_slice(),
        ),
        (
            "--show-attachment=rich",
            include_bytes!("../fixtures/qpdf-attachment-rich.bin").as_slice(),
        ),
    ] {
        let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn verbose_attachment_listing_does_not_decode_payloads() {
    let mut bytes = include_bytes!("../fixtures/qpdf-attachment-details.pdf").to_vec();
    let start = bytes
        .windows(8)
        .position(|value| value == b"42 0 obj")
        .unwrap();
    let filter = start
        + bytes[start..]
            .windows(11)
            .position(|value| value == b"FlateDecode")
            .unwrap();
    bytes[filter..filter + 11].copy_from_slice(b"BogusDecode");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &bytes,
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
    for (flags, expected) in [
        (
            "--verbose --list-attachments",
            include_bytes!("../fixtures/qpdf-attachment-details.txt").as_slice(),
        ),
        (
            "--show-attachment=bare",
            include_bytes!("../fixtures/qpdf-attachment-bare.bin").as_slice(),
        ),
    ] {
        let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        bytes
    );
}
