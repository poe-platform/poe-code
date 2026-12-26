use office_package_rust::xml::{Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><p><b>Bold</b> <i>Italic</i> <u>Underline</u></p></body></html>";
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

fn document(fs: &MemoryVfs, shell: &mut Shell, expected: &[&[(&str, bool)]]) -> String {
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
    let mut pending: Vec<_> = doc.nodes.iter().rev().map(|node| (node, false)).collect();
    let mut paragraphs = Vec::<Vec<(char, bool)>>::new();
    while let Some((node, mut bold)) = pending.pop() {
        if let Node::Element(el) = node {
            match el.tag.as_str() {
                "w:p" => paragraphs.push(Vec::new()),
                "w:r" => {
                    bold = el.children.iter().any(|node| {
                        let Node::Element(props) = node else {
                            return false;
                        };
                        props.tag == "w:rPr"
                            && props.children.iter().any(|node| {
                                let Node::Element(prop) = node else {
                                    return false;
                                };
                                prop.tag == "w:b"
                                    && !prop.attrs.iter().any(|(key, value)| {
                                        key == "w:val"
                                            && matches!(value.as_str(), "0" | "false" | "off")
                                    })
                            })
                    });
                }
                "w:br" => paragraphs.last_mut().unwrap().push(('\n', bold)),
                "w:t" => {
                    for child in &el.children {
                        if let Node::Text(text, _) = child {
                            if text.starts_with(' ') || text.ends_with(' ') {
                                assert!(
                                    el.attrs
                                        .iter()
                                        .any(|(k, v)| k == "xml:space" && v == "preserve")
                                );
                            }
                            paragraphs
                                .last_mut()
                                .unwrap()
                                .extend(text.chars().map(|c| (c, bold)));
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev().map(|node| (node, bold)));
        }
    }
    let expected: Vec<Vec<_>> = expected
        .iter()
        .map(|runs| {
            runs.iter()
                .flat_map(|(text, bold)| text.chars().map(|c| (c, *bold)))
                .collect()
        })
        .collect();
    assert_eq!(paragraphs, expected, "{xml}");
    xml
}

#[test]
fn scoped_bold_matches_recorded_libreoffice_docx() {
    // Recorded LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695, original-styles.docx SHA256
    // 0cf67687b18591c2842cb8bd3f40e7b60631aef3d7d177acab3810df09ed35de.
    // Compare text and bold scope only: Bold has w:b; the following spaces,
    // Italic and Underline do not. No live reference runs in this test.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    document(
        &fs,
        &mut shell,
        &[&[("Bold", true), (" Italic Underline", false)]],
    );
    assert_eq!(read(&fs, b"/input.html"), INPUT.as_bytes());
}

#[test]
fn bold_nesting_whitespace_and_blocks_keep_their_scope() {
    let input = concat!(
        "<p>  plain <B> α &amp; <strong>β</strong> γ </B> end  </p>",
        "<h1 style='page-break-before:always'><b>A<br>B</b> C</h1>",
        "<ul><li><b>First</b> item</li><li>Second</li></ul>",
        "<p><b>one<b>two</b>three</b>four<b></b></p>",
        "<pre>A\tB\nC</pre><table border='1'><tr><td>Cell</td></tr></table><p>After</p>"
    );
    let (fs, mut shell) = setup(input, usize::MAX);
    let xml = document(
        &fs,
        &mut shell,
        &[
            &[("plain ", false), ("α & β γ ", true), ("end", false)],
            &[("A\nB", true), (" C", false)],
            &[("• ", false), ("First", true), (" item", false)],
            &[("• Second", false)],
            &[("onetwothree", true), ("four", false)],
            &[("A       B", false)],
            &[("C", false)],
            &[("Cell", false)],
            &[("After", false)],
        ],
    );
    assert!(xml.contains("<w:pStyle w:val=\"Heading1\"/><w:pageBreakBefore/>"));
    assert!(xml.contains("<w:tcBorders>"));
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn bold_limits_and_cancellation_preserve_existing_files() {
    let input = format!("<p>{}</p>", "<b>B</b> ".repeat(256));
    for failure in ["generation", "input", "output", "filesystem", "cancel"] {
        let (fs, mut shell) = setup(
            &input,
            if failure == "filesystem" {
                4096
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
            "generation" => limits.max_input_bytes = 4096,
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
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/output", &Default::default())
                .unwrap()
                .len(),
            1
        );
    }
}
