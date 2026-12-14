use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn qpdf_reconstruction_requires_object_headers_on_separate_lines() {
    let fixtures = json::parse(
        include_bytes!("../fixtures/recovered-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let Some(Value::String(pdf)) = fixtures
        .get("cases")
        .and_then(|cases| cases.get("same-line-header"))
        .and_then(|case| case.get("pdf"))
    else {
        panic!("missing same-line-header fixture")
    };
    let original =
        String::from_utf8(base64_decode(&String::from_utf16(pdf).unwrap()).unwrap()).unwrap();
    // Native QPDF 12.4.2 rejects the exact fixture, but recovers when the
    // space before object 2 is replaced by a newline. Xrefs bypass scanning.
    for separator in [" ", "\n", "\r", "\r\n", "\n \t"] {
        for strict in [false, true] {
            let mut input =
                original.replace("endobj 2 0 obj", &format!("endobj{separator}2 0 obj"));
            if strict {
                input = input.replace(
                    "/Type /Page /Parent",
                    "/Type /Page /Resources << >> /Parent",
                );
                let xref = input.find("trailer").unwrap();
                let mut table = String::from("xref\n0 4\n0000000000 65535 f \n");
                for number in 1..=3 {
                    let offset = input.find(&format!("{number} 0 obj")).unwrap();
                    table.push_str(&format!("{offset:010} 00000 n \n"));
                }
                input.insert_str(xref, &table);
                input.push_str(&format!("startxref\n{xref}\n%%EOF\n"));
            }
            let rejected = !strict && separator == " ";
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                input.as_bytes(),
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
            for flags in ["", "--warning-exit-0"] {
                for (operation, payload) in [
                    ("--show-npages", "1\n"),
                    ("--show-pages", "page 1: 3 0 R\n  content:\n"),
                    ("--show-object=trailer", "<< /Root 1 0 R /Size 4 >>\n"),
                    ("out.pdf", ""),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        b"/out.pdf",
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                    let command = format!("qpdf in.pdf {operation} {flags}");
                    let result = shell.exec(&command).unwrap();
                    let status = if rejected {
                        2
                    } else if !strict && flags.is_empty() {
                        3
                    } else {
                        0
                    };
                    assert_eq!(
                        result.exit_code, status,
                        "{separator:?}, strict={strict}, {command}: {result:?}"
                    );
                    assert_eq!(result.stdout, if rejected { "" } else { payload });
                    assert!(!result.used_typescript_bridge);
                    if rejected {
                        assert!(
                            result
                                .stderr
                                .ends_with("qpdf: in.pdf: unable to find page tree\n"),
                            "{}",
                            result.stderr
                        );
                        assert!(!result.stderr.contains("operation succeeded"));
                    }
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/in.pdf",
                            &Default::default()
                        ))
                        .unwrap(),
                        input.as_bytes(),
                    );
                    let output = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/out.pdf",
                        &Default::default(),
                    ))
                    .unwrap();
                    if rejected || operation != "out.pdf" {
                        assert_eq!(output, b"KEEP");
                    } else {
                        assert!(output.starts_with(b"%PDF-"));
                        let reopened = shell.exec("qpdf out.pdf --show-npages").unwrap();
                        assert_eq!(
                            (
                                reopened.exit_code,
                                reopened.stdout.as_str(),
                                reopened.stderr.as_str()
                            ),
                            (0, "1\n", "")
                        );
                        assert!(!reopened.used_typescript_bridge);
                    }
                }
            }
        }
    }
}
