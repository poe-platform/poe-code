use office_package_rust::xml::{Element, Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = r#"<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p><a href="https://example.invalid/path?q=1&amp;x=2">External</a></p></body></html>"#;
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

fn elements<'a>(nodes: &'a [Node], tag: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(el) = node {
            if el.tag == tag {
                found.push(el);
            }
            found.extend(elements(&el.children, tag));
        }
    }
    found
}

fn attr<'a>(el: &'a Element, key: &str) -> &'a str {
    &el.attrs.iter().find(|(name, _)| name == key).unwrap().1
}

fn text(nodes: &[Node]) -> String {
    elements(nodes, "w:t")
        .iter()
        .flat_map(|el| &el.children)
        .filter_map(|node| match node {
            Node::Text(value, _) => Some(value.as_str()),
            _ => None,
        })
        .collect()
}

fn document(fs: &MemoryVfs, shell: &mut Shell, expected: &[(&str, &str)]) -> String {
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let part = |name| {
        String::from_utf8(
            parts
                .iter()
                .find(|p| p.name == name)
                .unwrap()
                .content
                .clone(),
        )
        .unwrap()
    };
    let xml = part("word/document.xml");
    let doc = parse(&xml, None, None).unwrap();
    let links = elements(&doc.nodes, "w:hyperlink");
    assert_eq!(links.len(), expected.len());
    let rels = parse(&part("word/_rels/document.xml.rels"), None, None).unwrap();
    let rels = elements(&rels.nodes, "Relationship");
    let ids: std::collections::BTreeSet<_> = rels.iter().map(|r| attr(r, "Id")).collect();
    assert_eq!(ids.len(), rels.len(), "relationship IDs must be unique");
    assert_eq!(
        attr(elements(&doc.nodes, "w:document")[0], "xmlns:r"),
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    );
    for (link, (label, target)) in links.iter().zip(expected) {
        assert_eq!(text(&link.children), *label);
        let rel = rels
            .iter()
            .find(|r| attr(r, "Id") == attr(link, "r:id"))
            .unwrap();
        assert_eq!(
            attr(rel, "Type"),
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
        );
        assert_eq!(attr(rel, "TargetMode"), "External");
        assert_eq!(attr(rel, "Target"), *target);
    }
    if !elements(&doc.nodes, "w:numPr").is_empty() {
        assert!(rels.iter().any(
            |r| attr(r, "Type").ends_with("/numbering") && attr(r, "Target") == "numbering.xml"
        ));
        parse(&part("word/numbering.xml"), None, None).unwrap();
    }
    xml
}

#[test]
fn external_hyperlink_matches_recorded_libreoffice_docx() {
    // LibreOffice WASM port 0.2.0, LO commit
    // 7528c0d406012e10c6ce34c3f24bf277302ec695; original-hyperlink.docx SHA256:
    // ae4ac83d884c2c44cc2c1faef37e1ddfe4d71b28f5f122ea365638da96a49828.
    // Recorded document.xml and its relationships preserve External and its
    // decoded destination. Compare these properties only, with no live reference.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    let xml = document(
        &fs,
        &mut shell,
        &[("External", "https://example.invalid/path?q=1&x=2")],
    );
    assert_eq!(text(&parse(&xml, None, None).unwrap().nodes), "External");
    assert_eq!(read(&fs, b"/input.html"), INPUT.as_bytes());
}

#[test]
fn links_preserve_scope_styles_whitespace_and_numbering_relationships() {
    let input = concat!(
        "<h1> Before <a href='https://example.invalid/?q=&quot;é&quot;&amp;x=&lt;x&gt;'>",
        "α <b>bold</b><br><i>italic</i> &amp; Ω</a> after </h1>",
        "<ul><li><a href='mailto:one@example.invalid'><u>Mail</u></a> tail</li></ul>",
        "<ol><li><a href='https://example.invalid/repeat'>é\t  Ω</a></li></ol>",
        "<p><a href='https://example.invalid/repeat'>Again</a> <a name='bookmark'>Plain</a></p>"
    );
    let (fs, mut shell) = setup(input, usize::MAX);
    let xml = document(
        &fs,
        &mut shell,
        &[
            ("α bolditalic & Ω", "https://example.invalid/?q=\"é\"&x=<x>"),
            ("Mail", "mailto:one@example.invalid"),
            ("é Ω", "https://example.invalid/repeat"),
            ("Again", "https://example.invalid/repeat"),
        ],
    );
    let doc = parse(&xml, None, None).unwrap();
    assert_eq!(
        text(&doc.nodes),
        "Before α bolditalic & Ω afterMail tail1. é ΩAgain Plain"
    );
    let links = elements(&doc.nodes, "w:hyperlink");
    assert_eq!(
        text(&elements(&links[0].children, "w:r")[1].children),
        "bold"
    );
    assert_eq!(elements(&links[0].children, "w:b").len(), 1);
    assert_eq!(elements(&links[0].children, "w:i").len(), 1);
    assert_eq!(elements(&links[0].children, "w:br").len(), 1);
    assert_eq!(elements(&links[1].children, "w:u").len(), 1);
    assert_eq!(elements(&doc.nodes, "w:pStyle").len(), 1);
    assert_eq!(elements(&doc.nodes, "w:numPr").len(), 1);
    assert_eq!(attr(links[2], "r:id"), attr(links[3], "r:id"));
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn hyperlink_limits_and_cancellation_preserve_existing_files() {
    let input = format!(
        "<p>{}</p>",
        "<a href='https://example.invalid/x'>x</a>y".repeat(64)
    );
    for failure in [
        "generation",
        "package",
        "input",
        "output",
        "filesystem",
        "cancel",
    ] {
        let input = if failure == "package" { INPUT } else { &input };
        let (fs, mut shell) = setup(
            input,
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
            "package" => limits.max_input_bytes = 1536,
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
                if matches!(failure, "generation" | "package") {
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
