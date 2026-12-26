use office_package_rust::xml::{Element, Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::sync::Arc;

const INPUT: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><ul><li>Outer<ul><li>Inner</li></ul></li><li>End</li></ul></body></html>";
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
    let mut pending: Vec<_> = nodes.iter().rev().collect();
    let mut found = Vec::new();
    while let Some(node) = pending.pop() {
        if let Node::Element(el) = node {
            if el.tag == tag {
                found.push(el);
            }
            pending.extend(el.children.iter().rev());
        }
    }
    found
}

fn attr<'a>(el: &'a Element, name: &str) -> &'a str {
    &el.attrs.iter().find(|(key, _)| key == name).unwrap().1
}

fn document(
    fs: &MemoryVfs,
    shell: &mut Shell,
    expected: &[(&str, Option<(usize, &str)>)],
) -> String {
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
    let paragraphs = elements(&doc.nodes, "w:p");
    assert_eq!(paragraphs.len(), expected.len());
    let numbering = parse(&part("word/numbering.xml"), None, None).unwrap();
    for (p, (text, level)) in paragraphs.iter().zip(expected) {
        let actual: String = elements(&p.children, "w:t")
            .iter()
            .flat_map(|el| &el.children)
            .filter_map(|node| match node {
                Node::Text(text, _) => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(&actual, text);
        let properties = elements(&p.children, "w:numPr");
        let Some((level, format)) = level else {
            assert!(properties.is_empty());
            continue;
        };
        assert_eq!(properties.len(), 1);
        let properties = &properties[0].children;
        assert_eq!(
            attr(elements(properties, "w:ilvl")[0], "w:val"),
            level.to_string()
        );
        let id = attr(elements(properties, "w:numId")[0], "w:val");
        assert_ne!(id, "0");
        let nums = elements(&numbering.nodes, "w:num");
        let num = nums.iter().find(|n| attr(n, "w:numId") == id).unwrap();
        let abstract_id = attr(elements(&num.children, "w:abstractNumId")[0], "w:val");
        let definitions = elements(&numbering.nodes, "w:abstractNum");
        let definition = definitions
            .iter()
            .find(|n| attr(n, "w:abstractNumId") == abstract_id)
            .unwrap();
        let levels = elements(&definition.children, "w:lvl");
        let definition = levels
            .iter()
            .find(|n| attr(n, "w:ilvl") == level.to_string())
            .unwrap();
        assert_eq!(
            attr(elements(&definition.children, "w:numFmt")[0], "w:val"),
            *format
        );
        assert!(!attr(elements(&definition.children, "w:lvlText")[0], "w:val").is_empty());
        assert!(
            attr(elements(&definition.children, "w:ind")[0], "w:left")
                .parse::<usize>()
                .unwrap()
                > 0
        );
    }
    let relationships = parse(&part("word/_rels/document.xml.rels"), None, None).unwrap();
    assert!(elements(&relationships.nodes, "Relationship").iter().any(|el| {
        attr(el, "Type") == "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering"
            && attr(el, "Target") == "numbering.xml"
    }));
    let types = parse(&part("[Content_Types].xml"), None, None).unwrap();
    assert!(elements(&types.nodes, "Override").iter().any(|el| {
        attr(el, "PartName") == "/word/numbering.xml"
            && attr(el, "ContentType")
                == "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"
    }));
    xml
}

#[test]
fn nested_bullets_match_recorded_libreoffice_docx() {
    // Recorded original-list-nested.docx from LibreOffice WASM port 0.2.0,
    // LO commit 7528c0d406012e10c6ce34c3f24bf277302ec695: Outer/Inner/End
    // are editable bullet paragraphs at levels 0/1/0. Compare that property
    // and text order only; this does not launch a live reference or compare layout.
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    document(
        &fs,
        &mut shell,
        &[
            ("Outer", Some((0, "bullet"))),
            ("Inner", Some((1, "bullet"))),
            ("End", Some((0, "bullet"))),
        ],
    );
    assert_eq!(read(&fs, b"/input.html"), INPUT.as_bytes());
}

#[test]
fn bullets_preserve_inline_styles_and_surrounding_blocks() {
    let input = concat!(
        "<h1>Heading</h1><ul><li><p><b>Outer</b> &amp; <i>é</i></p>",
        "<ul><li style='page-break-before:always'><u>Inner</u><br>line",
        "<ul><li>Deep</li></ul></li></ul>tail</li><li>End</li></ul>",
        "<p>After</p><ol><li>Numbered</li></ol>",
        "<ul><li><h1>New list</h1></li></ul><pre>A\tB</pre>",
        "<table border='1'><tr><td>Cell</td></tr></table>"
    );
    let (fs, mut shell) = setup(input, usize::MAX);
    let xml = document(
        &fs,
        &mut shell,
        &[
            ("Heading", None),
            ("Outer & é", Some((0, "bullet"))),
            ("Innerline", Some((1, "bullet"))),
            ("Deep", Some((2, "bullet"))),
            ("tail", None),
            ("End", Some((0, "bullet"))),
            ("After", None),
            ("Numbered", Some((0, "decimal"))),
            ("New list", Some((0, "bullet"))),
            ("A       B", None),
            ("Cell", None),
        ],
    );
    let doc = parse(&xml, None, None).unwrap();
    let paragraphs = elements(&doc.nodes, "w:p");
    assert_eq!(
        attr(elements(&paragraphs[0].children, "w:pStyle")[0], "w:val"),
        "Heading1"
    );
    assert_eq!(
        attr(elements(&paragraphs[8].children, "w:pStyle")[0], "w:val"),
        "Heading1"
    );
    assert_eq!(elements(&paragraphs[1].children, "w:b").len(), 1);
    assert_eq!(elements(&paragraphs[1].children, "w:i").len(), 1);
    assert_eq!(elements(&paragraphs[2].children, "w:u").len(), 1);
    assert_eq!(elements(&paragraphs[2].children, "w:br").len(), 1);
    assert_eq!(
        elements(&paragraphs[2].children, "w:pageBreakBefore").len(),
        1
    );
    assert_eq!(elements(&doc.nodes, "w:tcBorders").len(), 1);
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn bullet_text_exports_keep_visible_markers() {
    let (fs, mut shell) = setup(INPUT, usize::MAX);
    for format in ["txt", "html", "csv"] {
        let result = shell
            .exec(&format!(
                "soffice --convert-to {format} --outdir /output /input.html"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output =
            String::from_utf8(read(&fs, format!("/output/input.{format}").as_bytes())).unwrap();
        for text in ["• Outer", "• Inner", "• End"] {
            assert!(output.contains(text), "{format}: {output}");
        }
    }
}

#[test]
fn bullet_limits_and_cancellation_preserve_existing_files() {
    let input = format!("<ul>{}</ul>", "<li>Item</li>".repeat(128));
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
            "package" => limits.max_input_bytes = 2048,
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
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/output", &Default::default())
                .unwrap()
                .len(),
            1
        );
    }
}
