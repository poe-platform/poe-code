use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn json_pages_recover_content_streams_without_changing_payloads_or_lazy_reports() {
    let fixture = json::parse(
        include_bytes!("../fixtures/qpdf-json-page-recovery.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Object(cases) = fixture.get("cases").unwrap() else {
        panic!()
    };
    for (name, case) in cases {
        let fs = Arc::new(MemoryVfs::new());
        let bytes = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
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
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.exec("cd /").unwrap();
        let Value::Number(status) = case.get("status").unwrap() else {
            panic!()
        };
        let stream = shell.exec("qpdf in.pdf --show-object=4").unwrap();
        assert_eq!(stream.exit_code, *status as i32);
        assert_eq!(stream.stderr.is_empty(), *status == 0.);
        for zero in [false, true] {
            for suppress in [false, true] {
                let flags = format!(
                    "{} {}",
                    if zero { "--warning-exit-0" } else { "" },
                    if suppress { "--no-warn" } else { "" }
                );
                let result = shell
                    .exec(&format!("qpdf in.pdf --json --json-key=pages {flags}"))
                    .unwrap();
                assert_eq!(
                    (result.exit_code, result.stdout, result.stderr),
                    (
                        if zero { 0 } else { *status as i32 },
                        text(case.get("stdout").unwrap()),
                        if suppress {
                            String::new()
                        } else {
                            stream.stderr.clone()
                        },
                    ),
                    "{name:?}/{flags}"
                );
                assert!(!result.used_typescript_bridge);
                let count = shell
                    .exec(&format!("qpdf in.pdf --show-npages {flags}"))
                    .unwrap();
                assert_eq!(
                    (
                        count.exit_code,
                        count.stdout.as_str(),
                        count.stderr.as_str()
                    ),
                    (0, "1\n", "")
                );
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn json_pages_only_inspect_referenced_content_streams() {
    for contents in ["4 0 R", "[4 0 R 4 0 R]", "5 0 R"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        let mut expected = None;
        for length in [4, 1] {
            let mut pdf = String::from("%PDF-1.7\n");
            let mut offsets = Vec::new();
            for (i, object) in [
                "<< /Type /Catalog /Pages 2 0 R >>".into(),
                "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
                format!(
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Resources <<>> /Contents {contents} >>"
                ),
                format!("<< /Length {length} >>\nstream\nq Q\nendstream"),
                "[4 0 R 4 0 R]".into(),
                "<< /Length 1 >>\nstream\nunreferenced\nendstream".into(),
            ]
            .iter()
            .enumerate()
            {
                offsets.push(pdf.len());
                pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
            }
            let xref = pdf.len();
            pdf.push_str("xref\n0 7\n0000000000 65535 f \n");
            for offset in offsets {
                pdf.push_str(&format!("{offset:010} 00000 n \n"));
            }
            pdf.push_str(&format!(
                "trailer << /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
            ));
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                pdf.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("qpdf in.pdf --json --json-key=pages").unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.exit_code,
                if length == 4 { 0 } else { 3 },
                "{contents}: {result:?}"
            );
            if length == 4 {
                assert!(result.stderr.is_empty(), "{}", result.stderr);
                expected = Some(result.stdout);
            } else {
                assert_eq!(Some(result.stdout), expected);
                let stream = shell.exec("qpdf in.pdf --show-object=4").unwrap();
                assert!(!stream.stderr.is_empty());
                assert_eq!(result.stderr, stream.stderr);
            }
            for flags in ["--show-npages", "--show-pages"] {
                let result = shell.exec(&format!("qpdf in.pdf {flags}")).unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            }
        }
    }
}
