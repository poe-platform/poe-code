use office_package_rust::xml::{self, Node};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions};
use std::sync::Arc;

fn setup(input: &str, file_limit: usize) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::with_limits(MemoryVfsLimits {
        max_file_bytes: file_limit,
        ..Default::default()
    })
    .unwrap();
    for (path, bytes) in [
        (b"/input.html".as_slice(), input.as_bytes()),
        (b"/unrelated", b"keep"),
    ] {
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
    (shell, fs)
}

fn read(fs: &MemoryVfs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
}

fn convert(shell: &mut Shell) -> safe_bash_rust::ExecOutput {
    let result = shell
        .exec("soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.html")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    result
}

fn document(shell: &mut Shell) -> (Vec<String>, usize) {
    let result = shell
        .exec("unzip -p /output/input.docx word/document.xml")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let nodes = xml::parse(&result.stdout, None, None).unwrap().nodes;
    let mut pending: Vec<_> = nodes.iter().rev().collect();
    let mut events = Vec::new();
    let mut paragraphs = 0;
    while let Some(node) = pending.pop() {
        if let Node::Element(el) = node {
            match el.tag.as_str() {
                "w:p" => paragraphs += 1,
                "w:br" if el.attrs.iter().any(|(k, v)| k == "w:type" && v == "page") => {
                    events.push("[page break]".into());
                }
                "w:pageBreakBefore" => events.push("[page break]".into()),
                "w:t" => {
                    for child in &el.children {
                        if let Node::Text(text, _) = child {
                            events.push(text.clone());
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev());
        }
    }
    (events, paragraphs)
}

#[test]
fn authored_page_boundaries_match_recorded_libreoffice() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/soffice-html-page-breaks.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        let (mut shell, fs) = setup(input, usize::MAX);
        let result = convert(&mut shell);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let (events, paragraphs) = document(&mut shell);
        assert_eq!(
            serde_json::json!(events),
            case["events"],
            "{}",
            case["name"]
        );
        assert_eq!(serde_json::json!(paragraphs), case["paragraphs"]);
        assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
        assert_eq!(read(&fs, b"/unrelated"), b"keep");
    }
}

#[test]
fn paragraph_break_styles_do_not_add_or_duplicate_boundaries() {
    for (body, has_break) in [
        ("<p>First</p><p>Second</p>", false),
        (
            "<p>First</p><p style='page-break-before:auto'>Second</p>",
            false,
        ),
        (
            "<p>First</p><p style='page-break-before:always; page-break-before:auto'>Second</p>",
            false,
        ),
        (
            "<p>First</p><p><span style='page-break-before:always'>Second</span></p>",
            false,
        ),
        (
            "<p>First</p><p style='color:red; PAGE-BREAK-BEFORE: ALWAYS ;'>Second</p>",
            true,
        ),
        (
            "<p style='page-break-after:always'>First</p><p style='page-break-before:always'>Second</p>",
            true,
        ),
    ] {
        let (mut shell, fs) = setup(body, usize::MAX);
        let result = convert(&mut shell);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let expected = if has_break {
            vec!["First", "[page break]", "Second"]
        } else {
            vec!["First", "Second"]
        };
        assert_eq!(
            document(&mut shell),
            (expected.into_iter().map(String::from).collect(), 2),
            "{body}"
        );
        for format in ["txt:Text", "csv"] {
            let result = shell
                .exec(&format!(
                    "soffice --convert-to {format} --outdir /output /input.html"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let extension = format.split(':').next().unwrap();
            let output = read(&fs, format!("/output/input.{extension}").as_bytes());
            let output = std::str::from_utf8(&output)
                .unwrap()
                .trim_start_matches('\u{feff}');
            assert_eq!(output, "First\nSecond\n", "{format}: {body}");
        }
    }
}

#[test]
fn page_breaks_retain_headings_preformatted_text_and_tables() {
    let input = "<p style='page-break-after:always'>First</p><h1>Second</h1><pre>A  B\nC</pre><table><tr><td>D &amp; E</td></tr></table>";
    let (mut shell, _) = setup(input, usize::MAX);
    let result = convert(&mut shell);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        document(&mut shell),
        (
            ["First", "[page break]", "Second", "A  B", "C", "D & E"]
                .map(String::from)
                .to_vec(),
            5,
        )
    );
    let xml = shell
        .exec("unzip -p /output/input.docx word/document.xml")
        .unwrap()
        .stdout;
    assert!(xml.contains("<w:pPr><w:pStyle w:val=\"Heading1\"/><w:pageBreakBefore/></w:pPr>"));
    assert!(xml.contains("<w:t xml:space=\"preserve\">A  B</w:t>"));
    assert!(xml.contains("<w:tbl><w:tr><w:tc><w:p><w:r><w:t>D &amp; E</w:t>"));
}

#[test]
fn page_break_output_limits_preserve_existing_files() {
    let input = "<p>First</p><p style='page-break-before:always'>Second</p>";
    // Exercise both generation and filesystem publication limits.
    for generation_limit in [true, false] {
        let (mut shell, fs) = setup(input, if generation_limit { usize::MAX } else { 1024 });
        assert_eq!(
            shell
                .exec("mkdir /output; printf old > /output/input.docx")
                .unwrap()
                .exit_code,
            0
        );
        if generation_limit {
            let mut limits = shell.limits().clone();
            limits.max_input_bytes = 1024;
            shell.set_limits(limits);
        }
        let result = convert(&mut shell);
        assert_ne!(result.exit_code, 0);
        assert_eq!(read(&fs, b"/output/input.docx"), b"old");
        assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
        assert_eq!(read(&fs, b"/unrelated"), b"keep");
        let entries = read_fuse_directory(&fs.fuse(), b"/output", &Default::default()).unwrap();
        assert_eq!(entries.len(), 1, "temporary output must be removed");
    }
}
