use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions};
use std::sync::Arc;

const COMMAND: &str =
    "soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.rtf";

fn setup(input: &str, file_limit: usize) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::with_limits(MemoryVfsLimits {
        max_file_bytes: file_limit,
        ..Default::default()
    })
    .unwrap();
    for (path, bytes) in [
        (b"/input.rtf".as_slice(), input.as_bytes()),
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

fn document(shell: &mut Shell, fs: &MemoryVfs) -> (Vec<String>, usize, String) {
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let document = String::from_utf8(
        parts
            .into_iter()
            .find(|p| p.name == "word/document.xml")
            .unwrap()
            .content,
    )
    .unwrap();
    let nodes = xml::parse(&document, None, None).unwrap().nodes;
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
                        if let Node::Text(text, _) = child
                            && !text.is_empty()
                        {
                            events.push(text.clone());
                        }
                    }
                }
                _ => {}
            }
            pending.extend(el.children.iter().rev());
        }
    }
    (events, paragraphs, document)
}

#[test]
fn explicit_page_matches_recorded_libreoffice() {
    // Recorded LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695, original-rtf-page.docx SHA256
    // dd9731fd3058690c3d4cb45add0ab2f053fae5c1271021e2267db02f00557ae0.
    // Compare editable text order and the explicit page boundary only.
    let input = r"{\rtf1\ansi First\page Second}";
    let (mut shell, fs) = setup(input, usize::MAX);
    let (events, paragraphs, _) = document(&mut shell, &fs);
    assert_eq!(events, ["First", "[page break]", "Second"]);
    assert_eq!(paragraphs, 2);
    assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
    assert_eq!(read(&fs, b"/unrelated"), b"keep");
}

#[test]
fn pages_keep_order_styles_and_empty_pages() {
    for (input, expected, paragraphs) in [
        (
            r"{\rtf1 First\page\page Second\page}",
            vec![
                "First",
                "[page break]",
                "[page break]",
                "Second",
                "[page break]",
            ],
            4,
        ),
        (r"{\rtf1\page First}", vec!["[page break]", "First"], 2),
        (
            r"{\rtf1 First\par\page Second}",
            vec!["First", "[page break]", "Second"],
            3,
        ),
        (
            r"{\rtf1 First{\*\ignored \page hidden}\\page Second}",
            vec![r"First\page Second"],
            1,
        ),
    ] {
        let (mut shell, fs) = setup(input, usize::MAX);
        let (events, actual_paragraphs, _) = document(&mut shell, &fs);
        assert_eq!(events, expected, "{input}");
        assert_eq!(actual_paragraphs, paragraphs, "{input}");
        assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
    }
    let input = r"{\rtf1 {\b Caf\'e9\page \u945?}\sect\sectd\sbknone Third\page Fourth}";
    let (mut shell, fs) = setup(input, usize::MAX);
    let (events, paragraphs, xml) = document(&mut shell, &fs);
    assert_eq!(
        events,
        [
            "Café",
            "[page break]",
            "α",
            "Third",
            "[page break]",
            "Fourth"
        ]
    );
    assert_eq!(paragraphs, 4);
    assert!(xml.contains("<w:sectPr><w:type w:val=\"continuous\"/></w:sectPr>"));
    assert_eq!(xml.matches("<w:b/>").count(), 2);
    assert_eq!(xml.matches("<w:pStyle w:val=\"Heading1\"/>").count(), 1);
}

#[test]
fn page_output_limits_preserve_existing_files() {
    let input = r"{\rtf1\ansi First\page Second}";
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
        let result = shell.exec(COMMAND).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0);
        assert_eq!(read(&fs, b"/output/input.docx"), b"old");
        assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
        assert_eq!(read(&fs, b"/unrelated"), b"keep");
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/output", &Default::default())
                .unwrap()
                .len(),
            1
        );
    }
}
