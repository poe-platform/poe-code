use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn recorded_poppler_javascript_reports() {
    let fixture = json::parse(
        include_bytes!("fixtures/pdfinfo-javascript.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!()
    };
    for case in cases {
        let text = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!()
            };
            String::from_utf16(value).unwrap()
        };
        let fs = MemoryVfs::new();
        let input = base64_decode(&text("pdf")).unwrap();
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
        let result = shell
            .exec(&format!("pdfinfo {} /in.pdf", text("args")))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{}: {}", text("name"), result.stderr);
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            base64_decode(&text("stdout")).unwrap(),
            "{}",
            text("name")
        );
        assert_eq!(result.stderr, text("stderr"), "{}", text("name"));
        let summary = shell.exec("pdfinfo /in.pdf").unwrap();
        assert_eq!(summary.exit_code, 0, "{}", summary.stderr);
        assert!(
            summary.stdout.contains(if text("name") == "absent" {
                "JavaScript:      no\n"
            } else {
                "JavaScript:      yes\n"
            }),
            "{}: {}",
            text("name"),
            summary.stdout
        );
    }
}

fn document(catalog: &str, page: &str, extra: &[Vec<u8>]) -> Vec<u8> {
    use std::io::Write;
    let mut objects = vec![
        format!("<< /Type /Catalog /Pages 2 0 R {catalog} >>").into_bytes(),
        b"<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".to_vec(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] {page} >>").into_bytes(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>".to_vec(),
    ];
    objects.extend_from_slice(extra);
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj", index + 1).unwrap();
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Root 1 0 R /Size {} >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf
}

#[test]
fn action_cycles_and_repeated_occurrences_follow_the_command_contract() {
    let input = document(
        "/Names << /JavaScript 6 0 R >> /OpenAction 5 0 R /AcroForm << /Fields [7 0 R] >>",
        "/AA << /O 5 0 R >>",
        &[
            b"<< /S /JavaScript /JS (var audit = 1;) /Next [5 0 R << /S /JavaScript /JS (var next = 2;) >>] >>".to_vec(),
            b"<< /Names [(init) 5 0 R] /Kids [6 0 R] >>".to_vec(),
            b"<< /A 5 0 R /Kids [7 0 R] >>".to_vec(),
        ],
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdfinfo -js /in.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let expected = [
        "Name Dictionary \"init\"",
        "Open Document Action",
        "Field Activated",
        "Page Open",
    ]
    .into_iter()
    .map(|label| format!("{label}:\nvar audit = 1;\n\n{label}:\nvar next = 2;\n\n"))
    .collect::<String>();
    assert_eq!(result.stdout, expected);
    assert!(result.stderr.is_empty());
}

#[test]
fn excluded_page_scripts_are_not_decoded_but_summary_scans_all_pages() {
    let input = document(
        "",
        "/AA << /O << /S /JavaScript /JS 5 0 R >> >>",
        &[b"<< /Length 1 /Filter /Unsupported >>\nstream\nx\nendstream".to_vec()],
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdfinfo -js -f 2 -l 2 /in.pdf").unwrap();
    assert_eq!(
        (result.exit_code, result.stdout, result.stderr),
        (0, String::new(), String::new())
    );
    for flags in ["-js", "-f 2 -l 2"] {
        let result = shell.exec(&format!("pdfinfo {flags} /in.pdf")).unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
    }
    let input = document("", "/AA << /O << /S /JavaScript /JS (inert) >> >>", &[]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdfinfo -f 2 -l 2 /in.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.contains("JavaScript:      yes\n"));
    for flags in ["-f 3", "-f 2 -l 1"] {
        let result = shell.exec(&format!("pdfinfo -js {flags} /in.pdf")).unwrap();
        assert_eq!(result.exit_code, 99);
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn script_inspection_preserves_budgets_and_never_publishes_partial_output() {
    use safe_bash_byte_codec_engine::deflate::deflate;
    use safe_bash_checksum_engine::adler32;
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let script = format!("/* {} */", "x".repeat(4096));
    let mut compressed = deflate(script.as_bytes(), 6, vec![0x78, 0x9c], |_| {});
    compressed.extend_from_slice(&adler32(script.as_bytes(), 1).to_be_bytes());
    for (bytes, filter) in [
        (script.as_bytes(), ""),
        (compressed.as_slice(), "/Filter /FlateDecode"),
    ] {
        let mut stream = format!("<< /Length {} {filter} >>\nstream\n", bytes.len()).into_bytes();
        stream.extend_from_slice(bytes);
        stream.extend_from_slice(b"\nendstream");
        let input = document(
            "/OpenAction << /S /JavaScript /JS (first) /Next << /S /JavaScript /JS 5 0 R >> >>",
            "",
            &[stream],
        );
        let expected =
            format!("Open Document Action:\nfirst\n\nOpen Document Action:\n{script}\n\n");
        for (memory, output, tokens, held, cancelled, succeeds) in [
            (4 * 1024 * 1024, expected.len(), 10000, 0, false, true),
            (4 * 1024 * 1024, expected.len() - 1, 10000, 0, false, false),
            (4 * 1024 * 1024, 0, 10000, 0, false, false),
            (32768, usize::MAX, 10000, 0, false, false),
            (
                4 * 1024 * 1024,
                usize::MAX,
                10000,
                4 * 1024 * 1024,
                false,
                false,
            ),
            (4 * 1024 * 1024, usize::MAX, 8, 0, false, false),
            (4 * 1024 * 1024, usize::MAX, 10000, 0, true, false),
        ] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: memory,
                    max_output_bytes: output,
                    max_pdf_parser_tokens: tokens,
                    ..Default::default()
                },
                None,
            );
            budget.alloc_guard.try_reserve(held).unwrap();
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                "pdfinfo",
                &["-js".into(), "/in.pdf".into()],
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                succeeds,
                "memory={memory}, output={output}, tokens={tokens}, held={held}, cancelled={cancelled}: {}",
                result.stderr
            );
            if succeeds {
                assert_eq!(result.stdout, expected);
                assert!(result.stderr.is_empty());
            } else {
                assert!(result.stdout.is_empty());
                assert!(!result.stderr.is_empty());
            }
            assert_eq!(budget.alloc_guard.current_bytes(), held);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
            budget.alloc_guard.release(held);
        }
    }
}
