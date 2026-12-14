use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
    vfs::stream_string_to_bytes,
};
use std::sync::Arc;

#[test]
fn catalog_type_repairs_are_visible_in_inspection_and_rewrites() {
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
    for name in ["missingType", "invalidType", "indirectType", "size"] {
        let fixture = fixtures.get("cases").unwrap().get(name).unwrap();
        let mut input = base64_decode(&text(fixture.get("pdf").unwrap())).unwrap();
        if name == "size" {
            // Valid direct /Catalog control with an accurate trailer object count.
            input = String::from_utf8(input)
                .unwrap()
                .replace("/Size 12", "/Size 4")
                .into_bytes();
        }
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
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
        for operation in ["--show-object=1", "--json --json-key=qpdf"] {
            let report = fixture.get("reports").unwrap().get(operation).unwrap();
            let mut expected_stdout = base64_decode(&text(report.get("stdout").unwrap())).unwrap();
            if name == "size" {
                expected_stdout = String::from_utf8(expected_stdout)
                    .unwrap()
                    .replace("\"/Size\": 12", "\"/Size\": 4")
                    .into_bytes();
            }
            for flags in [
                "",
                "--warning-exit-0",
                "--no-warn",
                "--no-warn --warning-exit-0",
            ] {
                let command = format!("qpdf in.pdf {operation} {flags}");
                let result = shell.exec(&command).unwrap();
                let repaired = matches!(name, "missingType" | "invalidType");
                let status = if repaired && !flags.contains("--warning-exit-0") {
                    3
                } else {
                    0
                };
                let stderr = if repaired && !flags.contains("--no-warn") {
                    text(report.get("stderr").unwrap())
                } else {
                    String::new()
                };
                let actual = (
                    result.exit_code,
                    stream_string_to_bytes(&result.stdout),
                    result.stderr,
                );
                let expected = (status, expected_stdout.clone(), stderr);
                if actual != expected {
                    failures.push(format!("{name}/{command}: {actual:?} != {expected:?}"));
                }
                assert!(!result.used_typescript_bridge);
                for (path, bytes) in [
                    (b"/in.pdf".as_slice(), input.as_slice()),
                    (b"/out.pdf", b"KEEP"),
                ] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default()))
                            .unwrap(),
                        bytes,
                        "{name}/{command} changed {}",
                        String::from_utf8_lossy(path)
                    );
                }
            }
        }
        for operation in ["out.pdf", "--qdf out.pdf"] {
            let result = shell.exec(&format!("qpdf in.pdf {operation}")).unwrap();
            assert_eq!(result.exit_code, if matches!(name, "missingType" | "invalidType") { 3 } else { 0 }, "{name}/{operation}: {}", result.stderr);
            // Native QPDF 12.4.2 persists the repaired catalog in the new file.
            let reopened = shell.exec("qpdf out.pdf --show-npages").unwrap();
            assert_eq!((reopened.exit_code, reopened.stdout.as_str(), reopened.stderr.as_str()), (0, "0\n", ""), "{name}/{operation}");
            assert!(!result.used_typescript_bridge);
            assert!(!reopened.used_typescript_bridge);
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input);
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
