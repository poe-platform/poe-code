use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::{fmt::Write, sync::Arc};

const CONTENT: &str = "BT /F1 16 Tf 20 80 Td (INVOICE 138) Tj ET\n0 0.5 0 rg 20 20 80 20 re f\n";

fn input(stale: bool, root: &str) -> Vec<u8> {
    let mut pdf = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (index, body) in [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        format!("<< /Length {} >>\nstream\n{CONTENT}endstream", CONTENT.len()),
        "<< /Title (Final invoice 138) /Subject (Reused metadata object generation one) /Author (PDF audit) >>".into(),
    ].iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} {} obj\n{body}\nendobj", index + 1, usize::from(index == 5)).unwrap();
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 7\n0000000000 65535 f \n");
    for (index, offset) in offsets.into_iter().enumerate() {
        writeln!(
            pdf,
            "{offset:010} {:05} n ",
            usize::from(index == 5 && !stale)
        )
        .unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 7 /Root 1 0 R /{root} 6 1 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

fn shell(input: &[u8]) -> (Arc<MemoryVfs>, Shell) {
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
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn recovered_generations_preserve_referenced_objects_and_page_content() {
    // QPDF 12.4.3 preserves all three fields and returns 3 for the stale row,
    // while the control, differing in one xref generation byte, returns 0.
    for (root, update) in [("Info", false), ("ApplicationData", false), ("Info", true)] {
        for stale in [false, true] {
            let input = input(stale, root);
            let (fs, mut shell) = shell(&input);
            let option = if update {
                run_fuse_future(write_fuse_file(&fs.fuse(), b"/update.json",
                    br#"{"qpdf":[{"jsonversion":2},{"obj:6 1 R":{"value":{"/Title":"u:Updated title","/Subject":"u:Updated subject","/Author":"u:Updated author"}}}]}"#,
                    &Default::default())).unwrap();
                "--update-from-json=update.json"
            } else {
                ""
            };
            let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
            let result = shell
                .exec(&format!(
                    "qpdf in.pdf {option} --stream-data=preserve out.pdf"
                ))
                .unwrap();
            assert_eq!(result.exit_code, if stale { 3 } else { 0 }, "{result:?}");
            assert!(!result.used_typescript_bridge);
            if stale {
                for warning in [
                    "Attempting to reconstruct cross-reference table",
                    "object 6 0 not found in file after regenerating cross reference table",
                    "operation succeeded with warnings",
                ] {
                    assert!(result.stderr.contains(warning), "{result:?}");
                }
            } else {
                assert_eq!(result.stderr, "");
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
                before
            );

            let report = shell.exec("qpdf out.pdf --json").unwrap();
            assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
            let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
            let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
                panic!("qpdf objects")
            };
            let objects = &qpdf[1];
            let reference = objects
                .get("trailer")
                .unwrap()
                .get("value")
                .unwrap()
                .get(&format!("/{root}"))
                .unwrap_or_else(|| panic!("missing /{root}, stale={stale}: {objects:?}"));
            let metadata = objects
                .get(&format!("obj:{}", text(reference)))
                .expect("referenced generation must be serialized")
                .get("value")
                .unwrap();
            for (key, expected) in if update {
                [
                    ("/Title", "u:Updated title"),
                    ("/Subject", "u:Updated subject"),
                    ("/Author", "u:Updated author"),
                ]
            } else {
                [
                    ("/Title", "u:Final invoice 138"),
                    ("/Subject", "u:Reused metadata object generation one"),
                    ("/Author", "u:PDF audit"),
                ]
            } {
                assert_eq!(text(metadata.get(key).unwrap()), expected);
            }

            let content = shell
                .exec("qpdf out.pdf --show-object=5,0 --filtered-stream-data")
                .unwrap();
            assert_eq!(
                (
                    content.exit_code,
                    content.stdout.as_str(),
                    content.stderr.as_str()
                ),
                (0, CONTENT, "")
            );
            let pages = shell.exec("qpdf out.pdf --show-npages").unwrap();
            assert_eq!((pages.exit_code, pages.stdout.as_str()), (0, "1\n"));
            let page = objects.get("obj:3 0 R").unwrap().get("value").unwrap();
            assert_eq!(
                page.get("/MediaBox"),
                Some(&json::parse(b"[0,0,240,120]", Default::default()).unwrap())
            );
            for missing in ["6,0", "7,1"] {
                let result = shell
                    .exec(&format!("qpdf out.pdf --show-object={missing}"))
                    .unwrap();
                assert_eq!((result.exit_code, result.stdout.as_str()), (0, "null\n"));
            }
        }
    }
}

#[test]
fn recovery_does_not_alias_a_reference_to_the_missing_generation() {
    let input = String::from_utf8(input(true, "Info"))
        .unwrap()
        .replace("/Info 6 1 R", "/Info 6 0 R");
    let (_, mut shell) = shell(input.as_bytes());
    let result = shell
        .exec("qpdf in.pdf --stream-data=preserve out.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 3, "{result:?}");
    for id in ["6,0", "6,1"] {
        let result = shell
            .exec(&format!("qpdf out.pdf --show-object={id}"))
            .unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (0, "null\n"));
    }
}

#[test]
fn recovered_generation_failures_preserve_the_seeded_destination() {
    let input = input(true, "Info");
    for (option, limits) in [
        ("--suppress-recovery", ShellLimits::default()),
        (
            "",
            ShellLimits {
                max_pdf_parser_tokens: 5,
                ..Default::default()
            },
        ),
        (
            "",
            ShellLimits {
                max_memory_bytes: 512,
                ..Default::default()
            },
        ),
        (
            "",
            ShellLimits {
                max_output_bytes: 256,
                ..Default::default()
            },
        ),
    ] {
        let (fs, mut shell) = shell(&input);
        let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
        shell.set_limits(limits);
        let result = shell.exec(&format!(
            "qpdf {option} in.pdf --stream-data=preserve out.pdf"
        ));
        assert!(
            result.is_err() || result.as_ref().unwrap().exit_code == 2,
            "{result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
            before
        );
    }
}
