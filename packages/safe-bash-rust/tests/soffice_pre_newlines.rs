use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded @matbee/libreoffice-converter 2.7.2 outputs, independently confirmed
// with LibreOfficeDev 27.2.0.0.alpha0 (7528c0d406012e10c6ce34c3f24bf277302ec695).
// Each PRE line is a DOCX paragraph; tests never launch a reference executable.
const CASES: &[(&str, &str, &[&str])] = &[
    ("zero", "Alpha\nBeta", &["Alpha", "Beta"]),
    ("one", "Alpha\nBeta\n", &["Alpha", "Beta"]),
    ("two", "Alpha\nBeta\n\n", &["Alpha", "Beta", ""]),
    ("three", "Alpha\nBeta\n\n\n", &["Alpha", "Beta", "", ""]),
    ("leading-one", "\nAlpha\nBeta", &["Alpha", "Beta"]),
    ("leading-two", "\n\nAlpha\nBeta", &["", "Alpha", "Beta"]),
    (
        "leading-three",
        "\n\n\nAlpha\nBeta",
        &["", "", "Alpha", "Beta"],
    ),
    (
        "internal",
        "Alpha\n\nBeta\nGamma",
        &["Alpha", "", "Beta", "Gamma"],
    ),
    (
        "inline",
        "Alpha <b>Bold</b>  <i>Italic</i>\nBeta",
        &["Alpha Bold  Italic", "Beta"],
    ),
];

fn fixture(pre: &str) -> (MemoryVfs, Shell) {
    html_fixture(&format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><p>Before</p><pre>{pre}</pre><p>After</p></body></html>"
    ))
}

fn html_fixture(source: &str) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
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

fn read(fs: &MemoryVfs, path: &str) -> Vec<u8> {
    run_fuse_future(read_fuse_file(
        &fs.fuse(),
        path.as_bytes(),
        &Default::default(),
    ))
    .unwrap()
}

fn convert(shell: &mut Shell, command: &str) {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn pre_direct_text_matches_recorded_libreoffice() {
    for &(name, pre, lines) in CASES {
        let (fs, mut shell) = fixture(pre);
        convert(&mut shell, "soffice --headless --convert-to txt input.html");
        let expected = format!("Before\n{}\nAfter\n", lines.join("\n"));
        assert_eq!(read(&fs, "/input.txt"), expected.as_bytes(), "{name}");
    }
}

#[test]
fn pre_docx_paragraphs_match_recorded_libreoffice() {
    let cases = CASES
        .iter()
        .map(|&(name, pre, lines)| {
            let source = format!("<p>Before</p><pre>{pre}</pre><p>After</p>");
            let expected: Vec<_> = ["Before"]
                .into_iter()
                .chain(lines.iter().copied())
                .chain(["After"])
                .collect();
            (name, source, expected)
        })
        .chain([
            (
                "ordinary paragraph with break",
                "<p>Before</p><p>Alpha<br>Beta</p><p>After</p>".into(),
                vec!["Before", "Alpha\nBeta", "After"],
            ),
            (
                "ordinary paragraph source newline",
                "<p>Before</p><p>Alpha\nBeta</p><p>After</p>".into(),
                vec!["Before", "Alpha Beta", "After"],
            ),
        ]);
    for (name, source, expected) in cases {
        let (fs, mut shell) = html_fixture(&source);
        convert(
            &mut shell,
            "soffice --headless --convert-to 'docx:Office Open XML Text' input.html",
        );
        let parts = parse_zip_archive(&read(&fs, "/input.docx")).unwrap();
        let xml = String::from_utf8(
            parts
                .into_iter()
                .find(|p| p.name == "word/document.xml")
                .unwrap()
                .content,
        )
        .unwrap();
        let doc = parse(&xml, None, None).unwrap();
        let mut pending: Vec<_> = doc.nodes.iter().rev().collect();
        let mut paragraphs = Vec::new();
        while let Some(node) = pending.pop() {
            match node {
                Node::Element(el) => {
                    if el.tag == "w:p" {
                        paragraphs.push(String::new());
                    } else if el.tag == "w:br" {
                        paragraphs.last_mut().unwrap().push('\n');
                    }
                    pending.extend(el.children.iter().rev());
                }
                Node::Text(text, _) => paragraphs.last_mut().unwrap().push_str(text),
                _ => {}
            }
        }
        assert_eq!(paragraphs, expected, "{name}");
    }
}

#[test]
fn pre_docx_text_roundtrip_matches_recorded_libreoffice() {
    for &(name, pre, lines) in CASES {
        let (fs, mut shell) = fixture(pre);
        convert(
            &mut shell,
            "soffice --headless --convert-to 'docx:Office Open XML Text' input.html",
        );
        convert(&mut shell, "soffice --headless --convert-to txt input.docx");
        let expected = format!("\u{feff}Before\n{}\nAfter\n", lines.join("\n"));
        assert_eq!(read(&fs, "/input.txt"), expected.as_bytes(), "{name}");
    }
}

#[test]
fn pre_conversion_preserves_files_on_cancellation_and_limits() {
    for format in ["txt", "docx"] {
        for failure in ["cancel", "input", "output"] {
            let (fs, mut shell) = fixture(&format!("Alpha\nBeta{}", "\n".repeat(128)));
            let input = read(&fs, "/input.html");
            let output = format!("/input.{format}");
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                output.as_bytes(),
                b"original",
                &Default::default(),
            ))
            .unwrap();
            let token = CancellationToken::new();
            match failure {
                "cancel" => token.cancel(),
                "input" => shell.set_limits(ShellLimits {
                    max_input_bytes: 128,
                    ..Default::default()
                }),
                _ => shell.set_limits(ShellLimits {
                    max_output_bytes: 128,
                    ..Default::default()
                }),
            }
            let result = shell.exec_cancellable(
                &format!("soffice --headless --convert-to {format} input.html"),
                Default::default(),
                token,
            );
            if failure == "cancel" {
                assert!(result.unwrap_err().contains("cancelled"));
            } else if failure == "input" {
                assert!(result.unwrap_err().contains("maxInputBytes"));
            } else {
                assert!(result.unwrap_err().contains("maxOutputBytes"));
            }
            assert_eq!(read(&fs, &output), b"original");
            assert_eq!(read(&fs, "/input.html"), input);
        }
    }
}

#[test]
fn pre_docx_paragraph_expansion_obeys_document_byte_limit() {
    let (fs, mut shell) = fixture(&format!("Alpha{}", "\n".repeat(128)));
    shell.set_limits(ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.docx",
        b"original",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("soffice --headless --convert-to docx input.html")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
    assert!(result.stderr.contains("document exceeds byte limit"));
    assert_eq!(read(&fs, "/input.docx"), b"original");
}
