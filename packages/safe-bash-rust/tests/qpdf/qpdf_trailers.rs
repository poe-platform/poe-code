use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
    vfs::stream_string_to_bytes,
};
use std::sync::Arc;

#[test]
fn recovered_trailer_inspection_matches_backend_expectations() {
    let strict = json::parse(
        include_bytes!("../fixtures/strict-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let recovered = json::parse(
        include_bytes!("../fixtures/recovered-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/qpdf-trailer-parity.json"),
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
        let corpus = text(fixture.get("corpus").unwrap());
        let sources = if corpus == "strict-catalogs" {
            &strict
        } else {
            &recovered
        };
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
        // Native Rust snapshots retain backend-specific recovery diagnostics.
        // The trailerless regression below checks native QPDF status and stdout.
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
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn catalog_type_references_and_repair_warnings() {
    let fixtures = json::parse(
        include_bytes!("../fixtures/strict-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!("expected fixture string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for name in ["indirectType", "size", "missingType", "invalidType"] {
        let fixture = fixtures.get("cases").unwrap().get(name).unwrap();
        let mut input = base64_decode(&text(fixture.get("pdf").unwrap())).unwrap();
        if name == "size" {
            // The direct /Catalog control needs the actual object count.
            input = String::from_utf8(input)
                .unwrap()
                .replace("/Size 12", "/Size 4")
                .into_bytes();
        }
        for operation in ["--show-object=trailer", "--show-npages", "out.pdf"] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &input,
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
            let result = shell.exec(&format!("qpdf in.pdf {operation}")).unwrap();
            let report = fixture.get("reports").unwrap().get(operation).unwrap();
            let Value::Number(status) = report.get("status").unwrap() else {
                panic!()
            };
            let expected = if name == "size" {
                (
                    0,
                    String::new(),
                    match operation {
                        "--show-object=trailer" => b"<< /Root 1 0 R /Size 4 >>\n".to_vec(),
                        "--show-npages" => b"0\n".to_vec(),
                        _ => Vec::new(),
                    },
                )
            } else {
                (
                    *status as i32,
                    text(report.get("stderr").unwrap()),
                    base64_decode(&text(report.get("stdout").unwrap())).unwrap(),
                )
            };
            let actual = (
                result.exit_code,
                result.stderr,
                stream_string_to_bytes(&result.stdout),
            );
            if actual != expected {
                failures.push(format!("{name}/{operation}: {actual:?} != {expected:?}"));
            }
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input,
            );
            if operation == "out.pdf" && matches!(name, "indirectType" | "size") {
                let output = shell.exec("qpdf out.pdf --show-npages").unwrap();
                assert_eq!(
                    (
                        output.exit_code,
                        output.stdout.as_str(),
                        output.stderr.as_str()
                    ),
                    (0, "0\n", "")
                );
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn trailerless_catalog_is_visible_without_synthesizing_size() {
    let corpus = json::parse(
        include_bytes!("../fixtures/recovered-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let Some(Value::String(pdf)) = corpus
        .get("cases")
        .and_then(|cases| cases.get("catalog-without-trailer"))
        .and_then(|case| case.get("pdf"))
    else {
        panic!("missing trailerless fixture")
    };
    let original =
        String::from_utf8(base64_decode(&String::from_utf16(pdf).unwrap()).unwrap()).unwrap();
    assert_eq!(original.len(), 207);
    assert!(original.ends_with("%%EOF\n"));
    // QPDF 12.4.2 returns this Root dictionary and one page for both inputs.
    // Recovery warning wording is intentionally not compared with native QPDF.
    for input in [
        original.clone(),
        original.replace("%%EOF", "trailer << /Root 1 0 R >>\n%%EOF"),
    ] {
        for (operation, stdout) in [
            ("--show-object=trailer", "<< /Root 1 0 R >>\n"),
            ("--show-npages", "1\n"),
            ("out.pdf", ""),
        ] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input.as_bytes()),
                (b"/out.pdf", b"KEEP"),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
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
            let result = shell.exec(&format!("qpdf in.pdf {operation}")).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!((result.exit_code, result.stdout.as_str()), (3, stdout));
            assert!(result.stderr.contains("cross-reference table"));
            assert!(result.stderr.contains("operation succeeded with warnings"));
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input.as_bytes()
            );
            if operation == "out.pdf" {
                let reopened = shell.exec("qpdf out.pdf --show-npages").unwrap();
                assert!(!reopened.used_typescript_bridge);
                assert_eq!(
                    (
                        reopened.exit_code,
                        reopened.stdout.as_str(),
                        reopened.stderr.as_str()
                    ),
                    (0, "1\n", "")
                );
            } else {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
            }
        }
    }
}
