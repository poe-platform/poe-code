use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Original QPDF 12.4.2 selected the final option for both fixtures. The locked
// fixture uses reader/owner; both contain two pages, metadata and sample.bin.
const PLAIN: &[u8] =
    include_bytes!("../../safe-bash-command-qpdf/src/fixtures/encryption-order-plain.pdf");
const LOCKED: &[u8] =
    include_bytes!("../../safe-bash-command-qpdf/src/fixtures/encryption-order-locked.pdf");
const ENCRYPT: &str = "--encrypt new-reader new-owner 256 --";

#[test]
fn final_encryption_option_wins_and_preserves_document() {
    for input in [PLAIN, LOCKED] {
        for encrypt_last in [true, false] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input),
                (b"/plain.pdf", PLAIN),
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
            let flags = if encrypt_last {
                format!("--decrypt {ENCRYPT}")
            } else {
                format!("{ENCRYPT} --decrypt")
            };
            let result = shell
                .exec(&format!("qpdf in.pdf --password=reader {flags} out.pdf"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap();
            assert_eq!(
                output.windows(8).any(|s| s == b"/Encrypt"),
                encrypt_last,
                "{flags}"
            );
            for password in if encrypt_last {
                vec!["new-reader", "new-owner"]
            } else {
                vec![""]
            } {
                let report = shell
                    .exec(&format!(
                        "qpdf out.pdf --password={password} --show-encryption"
                    ))
                    .unwrap();
                assert_eq!(report.exit_code, 0, "{}", report.stderr);
                assert!(
                    report.stdout.contains(if encrypt_last {
                        "R = 6"
                    } else {
                        "File is not encrypted"
                    }),
                    "{}",
                    report.stdout
                );
                for option in ["--show-npages", "--show-attachment=sample.bin"] {
                    let expected = shell.exec(&format!("qpdf plain.pdf {option}")).unwrap();
                    let actual = shell
                        .exec(&format!("qpdf out.pdf --password={password} {option}"))
                        .unwrap();
                    assert_eq!(
                        (actual.exit_code, actual.stdout, actual.stderr),
                        (expected.exit_code, expected.stdout, expected.stderr)
                    );
                }
                let expected = shell.exec("pdftotext plain.pdf -").unwrap();
                let actual = shell
                    .exec(&format!("pdftotext -upw {password:?} out.pdf -"))
                    .unwrap();
                assert_eq!(
                    (actual.exit_code, actual.stdout, actual.stderr),
                    (expected.exit_code, expected.stdout, expected.stderr)
                );
                let expected = shell.exec("pdfinfo -f 1 -l 2 -box plain.pdf").unwrap();
                let actual = shell
                    .exec(&format!("pdfinfo -f 1 -l 2 -box -upw {password:?} out.pdf"))
                    .unwrap();
                assert_eq!((actual.exit_code, actual.stderr.as_str()), (0, ""));
                let fields = |text: &str| {
                    text.lines()
                        .filter(|line| {
                            ["Title:", "Author:", "Pages:", "Page "]
                                .iter()
                                .any(|key| line.starts_with(key))
                        })
                        .map(str::to_owned)
                        .collect::<Vec<_>>()
                };
                assert!(fields(&expected.stdout).len() >= 7, "{}", expected.stdout);
                assert_eq!(fields(&actual.stdout), fields(&expected.stdout));
                let report = shell
                    .exec(&format!(
                        "qpdf out.pdf --password={password} --json --json-key=qpdf --json-stream-data=inline"
                    ))
                    .unwrap();
                assert_eq!(report.exit_code, 0, "{}", report.stderr);
                let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
                let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
                    panic!()
                };
                let Value::Object(objects) = &qpdf[1] else {
                    panic!()
                };
                let expected = shell
                    .exec("qpdf plain.pdf --json --json-key=qpdf --json-stream-data=inline")
                    .unwrap();
                assert_eq!(expected.exit_code, 0, "{}", expected.stderr);
                let expected = json::parse(expected.stdout.as_bytes(), Default::default()).unwrap();
                let Value::Array(expected_qpdf) = expected.get("qpdf").unwrap() else {
                    panic!()
                };
                let Value::Object(expected_objects) = &expected_qpdf[1] else {
                    panic!()
                };
                let streams = |objects: &[(Vec<u16>, Value)]| {
                    let mut data = objects
                        .iter()
                        .filter_map(|(_, object)| object.get("stream")?.get("data"))
                        .map(|value| {
                            let Value::String(value) = value else {
                                panic!()
                            };
                            value.clone()
                        })
                        .collect::<Vec<_>>();
                    data.sort();
                    data
                };
                assert_eq!(streams(expected_objects).len(), 4);
                assert_eq!(streams(objects), streams(expected_objects));
                let info = objects
                    .iter()
                    .filter_map(|(_, object)| object.get("value"))
                    .find(|object| object.get("/CustomNumber").is_some())
                    .unwrap();
                assert_eq!(info.get("/CustomNumber"), Some(&Value::Number(17.0)));
                assert_eq!(info.get("/CustomBool"), Some(&Value::Bool(true)));
                assert_eq!(
                    info.get("/Custom"),
                    Some(&Value::String("b:00ff0102".encode_utf16().collect()))
                );
            }
            if encrypt_last {
                for password in ["wrong", "reader", "owner"] {
                    let result = shell
                        .exec(&format!("qpdf out.pdf --password={password} --check"))
                        .unwrap();
                    assert_eq!(result.exit_code, 2, "{}", result.stderr);
                    assert!(result.stderr.contains("invalid password"));
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn wrong_password_preserves_destination_with_either_final_option() {
    for encrypt_last in [true, false] {
        for primary in [true, false] {
            let fs = Arc::new(MemoryVfs::new());
            let input = if primary { LOCKED } else { PLAIN };
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input),
                (b"/locked.pdf", LOCKED),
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
            let flags = if encrypt_last {
                format!("--decrypt {ENCRYPT}")
            } else {
                format!("{ENCRYPT} --decrypt")
            };
            let source = if primary {
                "--password=wrong"
            } else {
                "--pages . 1 locked.pdf --password=wrong 1 --"
            };
            let result = shell
                .exec(&format!("qpdf in.pdf {source} {flags} out.pdf"))
                .unwrap();
            assert_eq!(result.exit_code, 2, "{}", result.stderr);
            assert!(result.stderr.contains("invalid password"));
            assert!(!result.used_typescript_bridge);
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input),
                (b"/locked.pdf", LOCKED),
                (b"/out.pdf", b"KEEP"),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    bytes
                );
            }
        }
    }
}
