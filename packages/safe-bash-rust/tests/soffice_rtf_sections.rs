use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::codecs::parse_zip_archive;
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

fn convert(shell: &mut Shell) -> safe_bash_rust::ExecOutput {
    let result = shell
        .exec("soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.rtf")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    result
}

fn paragraphs(fs: &MemoryVfs) -> serde_json::Value {
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let document = parts
        .iter()
        .find(|part| part.name == "word/document.xml")
        .unwrap();
    let document = std::str::from_utf8(&document.content).unwrap();
    // A line/page break is not a section boundary.
    assert!(!document.contains("<w:br"), "{document}");
    assert!(!document.contains("<w:pageBreakBefore"), "{document}");
    let nodes = xml::parse(document, None, None).unwrap().nodes;
    let mut pending: Vec<_> = nodes.iter().rev().collect();
    let mut paragraphs = Vec::new();
    while let Some(node) = pending.pop() {
        let Node::Element(el) = node else { continue };
        if el.tag == "w:p" {
            let mut text = String::new();
            let mut children: Vec<_> = el.children.iter().rev().collect();
            while let Some(child) = children.pop() {
                if let Node::Element(child) = child {
                    if child.tag == "w:t" {
                        for node in &child.children {
                            if let Node::Text(value, _) = node {
                                text.push_str(value);
                            }
                        }
                    }
                    children.extend(child.children.iter().rev());
                }
            }
            let mut section = None;
            for child in &el.children {
                if let Node::Element(properties) = child
                    && properties.tag == "w:pPr"
                {
                    for child in &properties.children {
                        if let Node::Element(properties) = child
                            && properties.tag == "w:sectPr"
                        {
                            for child in &properties.children {
                                if let Node::Element(kind) = child
                                    && kind.tag == "w:type"
                                {
                                    section = kind
                                        .attrs
                                        .iter()
                                        .find(|(name, _)| name == "w:val")
                                        .map(|(_, value)| value.clone());
                                }
                            }
                        }
                    }
                }
            }
            paragraphs.push(serde_json::json!({ "text": text, "section": section }));
        } else {
            pending.extend(el.children.iter().rev());
        }
    }
    serde_json::json!(paragraphs)
}

#[test]
fn next_page_section_matches_recorded_libreoffice() {
    let reference: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/soffice-rtf-sections.json")).unwrap();
    let input = reference["input"].as_str().unwrap();
    let (mut shell, fs) = setup(input, usize::MAX);
    let result = convert(&mut shell);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(paragraphs(&fs), reference["paragraphs"]);
    assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
    assert_eq!(read(&fs, b"/unrelated"), b"keep");
}

#[test]
fn sections_preserve_paragraph_order_and_empty_paragraphs() {
    for (input, expected) in [
        (
            r"{\rtf1 First\par More\sect\sectd\sbkpage Second\sect\sectd\sbkpage Third}",
            vec![
                ("First", None),
                ("More", Some("nextPage")),
                ("Second", Some("nextPage")),
                ("Third", None),
            ],
        ),
        (
            r"{\rtf1 First\par\sect\sectd\sbkpage Second}",
            vec![("First", None), ("", Some("nextPage")), ("Second", None)],
        ),
        (
            r"{\rtf1\sect\sectd\sbkpage First\sect\sectd\sbkpage}",
            vec![
                ("", Some("nextPage")),
                ("First", Some("nextPage")),
                ("", None),
            ],
        ),
        (
            r"{\rtf1 First\sect\sectd\sbkpage\sect\sectd\sbkpage Last}",
            vec![
                ("First", Some("nextPage")),
                ("", Some("nextPage")),
                ("Last", None),
            ],
        ),
    ] {
        let (mut shell, fs) = setup(input, usize::MAX);
        let result = convert(&mut shell);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let expected: Vec<_> = expected
            .into_iter()
            .map(|(text, section)| serde_json::json!({ "text": text, "section": section }))
            .collect();
        assert_eq!(paragraphs(&fs), serde_json::json!(expected), "{input}");
    }
}

#[test]
fn section_controls_use_decoded_visible_rtf_and_keep_text_properties() {
    for (input, expected) in [
        (
            r"{\rtf1\ansi\sectd\sbkpage First\par Second}",
            vec![("First", None), ("Second", None)],
        ),
        (
            r"{\rtf1\ansi First\\sect{\*\ignored \sect\sectd\sbkpage hidden}Second}",
            vec![(r"First\sectSecond", None)],
        ),
        (
            r"{\rtf1\ansi{\colortbl;\red255\green0\blue0;}\cf1 Caf\'e9 &\sect\sectd\sbkpage {\b \u945?}<end>}",
            vec![("Café &", Some("nextPage")), ("α<end>", None)],
        ),
        (
            r"{\rtf1 First\sect\sectd\sbknone Second\sect\sectd\sbkpage Third}",
            vec![
                ("First", Some("continuous")),
                ("Second", Some("nextPage")),
                ("Third", None),
            ],
        ),
    ] {
        let (mut shell, fs) = setup(input, usize::MAX);
        let result = convert(&mut shell);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let expected: Vec<_> = expected
            .into_iter()
            .map(|(text, section)| serde_json::json!({ "text": text, "section": section }))
            .collect();
        assert_eq!(paragraphs(&fs), serde_json::json!(expected), "{input}");
        let parts = parse_zip_archive(&read(&fs, b"/output/input.docx")).unwrap();
        let xml = std::str::from_utf8(
            &parts
                .iter()
                .find(|p| p.name == "word/document.xml")
                .unwrap()
                .content,
        )
        .unwrap();
        // Retain the existing first-paragraph style independently of sections.
        assert_eq!(xml.matches("<w:pStyle w:val=\"Heading1\"/>").count(), 1);
        assert_eq!(read(&fs, b"/input.rtf"), input.as_bytes());
    }
}

#[test]
fn section_output_limits_preserve_existing_files() {
    let input = r"{\rtf1\ansi First\sect\sectd\sbkpage Second}";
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
