use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn input(name: &str) -> Vec<u8> {
    let fixture = json::parse(
        include_bytes!("../fixtures/strict-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let Value::String(pdf) = fixture
        .get("cases")
        .unwrap()
        .get(name)
        .unwrap()
        .get("pdf")
        .unwrap()
    else {
        panic!("expected PDF fixture")
    };
    let bytes = base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    if name == "size" {
        // A valid catalog with an accurate trailer object count.
        String::from_utf8(bytes)
            .unwrap()
            .replace("/Size 12", "/Size 4")
            .into_bytes()
    } else {
        bytes
    }
}

fn shell(input: &[u8], max_output_bytes: usize) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/out.pdf", b"KEEP")] {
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
    shell.set_limits(ShellLimits {
        max_output_bytes,
        ..Default::default()
    });
    (shell, fs)
}

#[test]
fn fatal_diagnostics_do_not_reserve_a_success_summary() {
    let input = input("wrong");
    // Recorded qpdf 12.4.2 diagnostic: 77 warning bytes + 39 fatal bytes.
    let expected = "WARNING: in.pdf: Catalog: setting missing or invalid /Type entry to /Catalog\nqpdf: in.pdf: unable to find page tree\n";
    assert_eq!(expected.len(), 116);
    for operation in [
        "--show-object=1",
        "--show-object=trailer",
        "--show-npages",
        "--show-pages",
        "--show-xref",
        "--json --json-key=qpdf",
        "--check",
        "out.pdf",
        "--replace-input",
    ] {
        for allowance in [32, 33, 115, 116, 117, 1024] {
            let (mut shell, fs) = shell(&input, allowance);
            let command = format!("qpdf in.pdf {operation}");
            let result = shell.exec(&command);
            if allowance < 33 {
                assert!(result.unwrap_err().contains("maxOutputBytes"), "{command}");
            } else {
                let result = result.unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (
                        2,
                        "",
                        if allowance < 116 {
                            "qpdf: output byte limit exceeded\n"
                        } else {
                            expected
                        }
                    ),
                    "{command}, allowance {allowance}"
                );
            }
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input.as_slice()),
                (b"/out.pdf", b"KEEP"),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    bytes
                );
            }
            assert!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf.~qpdf-orig",
                    &Default::default()
                ))
                .is_err()
            );
        }
    }
}

#[test]
fn successful_inspection_accounts_for_the_warning_summary() {
    for (name, expected_status, expected_stderr) in [
        (
            "missingType",
            3,
            "WARNING: in.pdf: Catalog: setting missing or invalid /Type entry to /Catalog\nqpdf: operation succeeded with warnings\n",
        ),
        ("size", 0, ""),
    ] {
        let input = input(name);
        let exact = 2 + expected_stderr.len();
        for allowance in [exact - 1, exact, exact + 1] {
            let (mut shell, _) = shell(&input, allowance);
            let result = shell.exec("qpdf in.pdf --show-npages");
            if allowance < exact {
                if allowance < 33 {
                    assert!(result.unwrap_err().contains("maxOutputBytes"));
                } else {
                    let result = result.unwrap();
                    assert_eq!(
                        (
                            result.exit_code,
                            result.stdout.as_str(),
                            result.stderr.as_str()
                        ),
                        (2, "", "qpdf: output byte limit exceeded\n")
                    );
                }
            } else {
                let result = result.unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (expected_status, "0\n", expected_stderr)
                );
            }
        }
    }
}

#[test]
fn publication_reserves_warning_summary_and_backup_notice() {
    let input = input("missingType");
    for (operation, flags) in ["out.pdf", "--replace-input"]
        .into_iter()
        .flat_map(|operation| {
            [
                "",
                "--warning-exit-0",
                "--no-warn",
                "--no-warn --warning-exit-0",
            ]
            .map(|flags| (operation, flags))
        })
    {
        let command = format!("qpdf in.pdf {operation} {flags}");
        let expected_status = if flags.contains("--warning-exit-0") {
            0
        } else {
            3
        };
        let destination = if operation == "--replace-input" {
            b"/in.pdf".as_slice()
        } else {
            b"/out.pdf"
        };
        let (mut unbounded, fs) = shell(&input, 1024 * 1024);
        let result = unbounded.exec(&command).unwrap();
        assert_eq!(
            result.exit_code, expected_status,
            "{command}: {}",
            result.stderr
        );
        let expected_stderr = format!(
            "{}{}{}",
            if flags.contains("--no-warn") {
                ""
            } else {
                "WARNING: in.pdf: Catalog: setting missing or invalid /Type entry to /Catalog\n"
            },
            if operation == "--replace-input" {
                "qpdf: there are warnings; original file kept in in.pdf.~qpdf-orig\n"
            } else {
                ""
            },
            if flags.contains("--no-warn") {
                ""
            } else {
                "qpdf: operation succeeded with warnings; resulting file may have some problems\n"
            }
        );
        assert_eq!(result.stderr, expected_stderr, "{command}");
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), destination, &Default::default())).unwrap();
        let exact = output.len() + expected_stderr.len();
        for allowance in [exact - 1, exact] {
            let (mut shell, fs) = shell(&input, allowance);
            let result = shell.exec(&command).unwrap();
            assert!(result.stdout.is_empty());
            if allowance == exact {
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (expected_status, expected_stderr.as_str())
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), destination, &Default::default()))
                        .unwrap()
                        .len(),
                    output.len()
                );
                if operation == "--replace-input" {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/in.pdf.~qpdf-orig",
                            &Default::default()
                        ))
                        .unwrap(),
                        input
                    );
                }
            } else {
                assert_eq!(result.exit_code, 2);
                assert!(result.stderr.contains("output byte limit exceeded"));
                for (path, bytes) in [
                    (b"/in.pdf".as_slice(), input.as_slice()),
                    (b"/out.pdf", b"KEEP"),
                ] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default()))
                            .unwrap(),
                        bytes
                    );
                }
                assert!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/in.pdf.~qpdf-orig",
                        &Default::default()
                    ))
                    .is_err()
                );
            }
        }
    }
}
