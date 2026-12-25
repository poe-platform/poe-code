use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><p>Alpha<br>Beta<br>Gamma</p></body></html>";
const COMMAND: &str =
    "soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.html";

fn setup(input: &str, file_limit: usize) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::with_limits(MemoryVfsLimits {
        max_file_bytes: file_limit,
        ..Default::default()
    })
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.html",
        input.as_bytes(),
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

fn read(fs: &MemoryVfs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
}

fn document(fs: &MemoryVfs, shell: &mut Shell, expected: &[&str]) -> String {
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let xml = String::from_utf8(
        parts
            .into_iter()
            .find(|part| part.name == "word/document.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    let doc = parse(&xml, None, None).unwrap();
    let mut pending: Vec<_> = doc.nodes.iter().rev().collect();
    let mut paragraphs = Vec::<String>::new();
    while let Some(node) = pending.pop() {
        if let Node::Element(el) = node {
            match el.tag.as_str() {
                "w:p" => paragraphs.push(String::new()),
                "w:br" => {
                    assert!(
                        el.attrs
                            .iter()
                            .all(|(key, value)| { key != "w:type" || value == "textWrapping" })
                    );
                    paragraphs.last_mut().unwrap().push('\n');
                }
                "w:t" => {
                    for child in &el.children {
                        if let Node::Text(text, _) = child {
                            assert!(!text.contains(['\n', '\r']), "literal text newline: {xml}");
                            paragraphs.last_mut().unwrap().push_str(text);
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev());
        }
    }
    assert_eq!(paragraphs, expected);
    xml
}

#[test]
fn html_line_breaks_match_recorded_libreoffice_docx() {
    // Recorded LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695, original-breaks.docx SHA256
    // 85f6ceafac729eefdce5f7470040f95ab6a639a82673c927e5e444cd217a4931.
    // Its one paragraph contains Alpha, w:br, Beta, w:br, Gamma in order.
    // Only this editable structure is compared; no live reference is launched.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    document(&fs, &mut shell, &["Alpha\nBeta\nGamma"]);
    assert_eq!(read(&fs, b"/input.html"), INPUT.as_bytes());
}

#[test]
fn line_breaks_preserve_empty_lines_and_surrounding_structure() {
    let input = concat!(
        "<p>Before\nparagraph</p><h1 style='page-break-before:always'>",
        "<br>Alpha &amp; &lt;Beta&gt;<BR/><br/>Γάμμα<br></h1>",
        "<pre>A  B\nC</pre><table><tr><td>Cell</td></tr></table><p>After</p>"
    );
    let (fs, mut shell) = setup(input, usize::MAX);
    let xml = document(
        &fs,
        &mut shell,
        &[
            "Before paragraph",
            "\nAlpha & <Beta>\n\nΓάμμα\n",
            "A  B",
            "C",
            "Cell",
            "After",
        ],
    );
    assert!(xml.contains("<w:pPr><w:pStyle w:val=\"Heading1\"/><w:pageBreakBefore/></w:pPr>"));
    assert!(xml.contains("<w:t xml:space=\"preserve\">A  B</w:t>"));
    assert!(xml.contains("<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t>"));
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn line_break_limits_and_cancellation_preserve_existing_files() {
    let input = format!("<p>Alpha{}Beta</p>", "<br>".repeat(256));
    for failure in ["generation", "input", "output", "filesystem", "cancel"] {
        let (fs, mut shell) = setup(
            &input,
            if failure == "filesystem" {
                2048
            } else {
                usize::MAX
            },
        );
        assert_eq!(
            shell
                .exec("mkdir /output; printf old > /output/input.docx; printf keep > /unrelated")
                .unwrap()
                .exit_code,
            0
        );
        let mut limits = shell.limits().clone();
        match failure {
            "generation" => limits.max_input_bytes = 2048,
            "input" => limits.max_input_bytes = 128,
            "output" => limits.max_output_bytes = 128,
            _ => {}
        }
        shell.set_limits(limits);
        let token = CancellationToken::new();
        if failure == "cancel" {
            token.cancel();
        }
        let result = shell.exec_cancellable(COMMAND, Default::default(), token);
        match failure {
            "cancel" => assert!(result.unwrap_err().contains("cancelled")),
            "input" => assert!(result.unwrap_err().contains("maxInputBytes")),
            "output" => assert!(result.unwrap_err().contains("maxOutputBytes")),
            _ => {
                let result = result.unwrap();
                assert_ne!(result.exit_code, 0, "{failure}");
                assert!(!result.used_typescript_bridge);
                if failure == "generation" {
                    assert!(result.stderr.contains("document exceeds byte limit"));
                }
            }
        }
        assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
        assert_eq!(read(&fs, b"/output/input.docx"), b"old");
        assert_eq!(read(&fs, b"/unrelated"), b"keep");
        let entries = read_fuse_directory(&fs.fuse(), b"/output", &Default::default()).unwrap();
        assert_eq!(entries.len(), 1, "temporary output must be removed");
    }
}
