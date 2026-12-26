use office_package_rust::xml::{Element, Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions,
};
use std::collections::BTreeMap;
use std::sync::Arc;

const START: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><ol start=\"3\"><li>Third</li><li>Fourth</li></ol></body></html>";
const VALUE: &str = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><ol><li>One</li><li value=\"5\">Five</li><li>Six</li></ol></body></html>";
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

// Resolve numbering through the package relationships and definitions, then
// evaluate counters independently of the writer. None is an ordinary paragraph;
// Some((level, None)) is a bullet, Some((level, Some(n))) is decimal numbering.
fn document(
    fs: &MemoryVfs,
    shell: &mut Shell,
    expected: &[(&str, Option<(usize, Option<i32>)>)],
) -> (String, Vec<Option<String>>) {
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let parts = parse_zip_archive(&read(fs, b"/output/input.docx")).unwrap();
    let part = |name| {
        String::from_utf8(
            parts
                .iter()
                .find(|p| p.name == name)
                .expect(name)
                .content
                .clone(),
        )
        .unwrap()
    };
    let xml = part("word/document.xml");
    let doc = parse(&xml, None, None).unwrap();
    let paragraphs = elements(&doc.nodes, "w:p");
    assert_eq!(paragraphs.len(), expected.len());
    let rels = parse(&part("word/_rels/document.xml.rels"), None, None).unwrap();
    let relationships = elements(&rels.nodes, "Relationship");
    let rel = relationships
        .iter()
        .find(|r| {
            attr(r, "Type")
                == "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering"
        })
        .expect("numbering relationship");
    let target = format!("word/{}", attr(rel, "Target"));
    let numbering = parse(&part(&target), None, None).unwrap();
    let types = parse(&part("[Content_Types].xml"), None, None).unwrap();
    assert!(elements(&types.nodes, "Override").iter().any(|el| attr(el, "PartName") == format!("/{target}") && attr(el, "ContentType") == "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"));
    let mut counters = BTreeMap::new();
    let mut ids = Vec::new();
    for (p, (text, list)) in paragraphs.iter().zip(expected) {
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
        let Some((level, number)) = list else {
            assert!(properties.is_empty());
            ids.push(None);
            continue;
        };
        assert_eq!(properties.len(), 1);
        let properties = &properties[0].children;
        let ilvl = attr(elements(properties, "w:ilvl")[0], "w:val");
        assert_eq!(ilvl, level.to_string());
        let id = attr(elements(properties, "w:numId")[0], "w:val");
        assert_ne!(id, "0");
        ids.push(Some(id.to_owned()));
        let nums = elements(&numbering.nodes, "w:num");
        let num = nums.iter().find(|n| attr(n, "w:numId") == id).unwrap();
        let abstract_id = attr(elements(&num.children, "w:abstractNumId")[0], "w:val");
        let definitions = elements(&numbering.nodes, "w:abstractNum");
        let definition = definitions
            .iter()
            .find(|n| attr(n, "w:abstractNumId") == abstract_id)
            .unwrap();
        let levels = elements(&definition.children, "w:lvl");
        let definition = levels.iter().find(|n| attr(n, "w:ilvl") == ilvl).unwrap();
        assert_eq!(
            attr(elements(&definition.children, "w:numFmt")[0], "w:val"),
            if number.is_some() {
                "decimal"
            } else {
                "bullet"
            }
        );
        if let Some(number) = number {
            assert_eq!(
                attr(elements(&definition.children, "w:lvlText")[0], "w:val"),
                format!("%{}.", level + 1)
            );
            let overrides = elements(&num.children, "w:lvlOverride");
            let start = overrides
                .iter()
                .find(|o| attr(o, "w:ilvl") == ilvl)
                .and_then(|o| elements(&o.children, "w:startOverride").first().copied())
                .unwrap_or(elements(&definition.children, "w:start")[0]);
            let value = counters
                .entry((id, ilvl))
                .or_insert_with(|| attr(start, "w:val").parse::<i64>().unwrap());
            assert_eq!(*value, i64::from(*number), "{text}");
            *value += 1;
        }
    }
    (xml, ids)
}

#[test]
fn ordered_start_matches_recorded_libreoffice_docx() {
    // LibreOffice WASM port 0.2.0, commit 7528c0d406012e10c6ce34c3f24bf277302ec695.
    // Retained original-list-start.docx SHA256:
    // 02f542354e0554a7810d1893538c60fe1e8067bd6cea999b49e30f7be424e889.
    // Third/Fourth share decimal numbering starting at 3, with no literal labels.
    let (fs, mut shell) = setup(START, usize::MAX);
    let (_, ids) = document(
        &fs,
        &mut shell,
        &[
            ("Third", Some((0, Some(3)))),
            ("Fourth", Some((0, Some(4)))),
        ],
    );
    assert_eq!(ids[0], ids[1]);
    assert_eq!(read(&fs, b"/input.html"), START.as_bytes());
}

#[test]
fn item_restart_matches_recorded_libreoffice_labels() {
    // Same pinned LibreOffice reference: direct HTML and DOCX readback display
    // 1. One / 5. Five / 6. Six (also confirmed by MuPDF 1.28.6 structured text).
    // Check numbering semantics and text order only; no live reference or layout claim.
    let (fs, mut shell) = setup(VALUE, usize::MAX);
    let (_, ids) = document(
        &fs,
        &mut shell,
        &[
            ("One", Some((0, Some(1)))),
            ("Five", Some((0, Some(5)))),
            ("Six", Some((0, Some(6)))),
        ],
    );
    assert_ne!(ids[0], ids[1]);
    assert_eq!(ids[1], ids[2]);
    assert_eq!(read(&fs, b"/input.html"), VALUE.as_bytes());
}

#[test]
fn nested_and_separate_lists_keep_counters_styles_and_surrounding_blocks() {
    let input = concat!(
        "<h1>Heading</h1><ol start='3'><li><p><b>Third</b></p><p>tail</p>",
        "<ul><li>Bullet</li></ul><ol start='7'><li><i>Seven</i></li><li value='10'>Ten</li><li>Eleven</li></ol></li>",
        "<li style='page-break-before:always'><a href='https://example.invalid'>Fourth</a><br>line</li></ol>",
        "<p>After</p><ol><li>New</li></ol><pre>A\tB</pre><table border='1'><tr><td>Cell</td></tr></table>"
    );
    let (fs, mut shell) = setup(input, usize::MAX);
    let (xml, ids) = document(
        &fs,
        &mut shell,
        &[
            ("Heading", None),
            ("Third", Some((0, Some(3)))),
            ("tail", None),
            ("Bullet", Some((1, None))),
            ("Seven", Some((1, Some(7)))),
            ("Ten", Some((1, Some(10)))),
            ("Eleven", Some((1, Some(11)))),
            ("Fourthline", Some((0, Some(4)))),
            ("After", None),
            ("New", Some((0, Some(1)))),
            ("A       B", None),
            ("Cell", None),
        ],
    );
    assert_eq!(ids[1], ids[7]);
    assert_ne!(ids[1], ids[9]);
    assert_ne!(ids[4], ids[5]);
    assert_eq!(ids[5], ids[6]);
    let doc = parse(&xml, None, None).unwrap();
    let paragraphs = elements(&doc.nodes, "w:p");
    assert_eq!(elements(&paragraphs[1].children, "w:b").len(), 1);
    assert_eq!(elements(&paragraphs[4].children, "w:i").len(), 1);
    for tag in ["w:hyperlink", "w:br", "w:pageBreakBefore"] {
        assert_eq!(elements(&paragraphs[7].children, tag).len(), 1);
    }
    assert_eq!(elements(&doc.nodes, "w:tcBorders").len(), 1);
    assert_eq!(
        attr(elements(&paragraphs[0].children, "w:pStyle")[0], "w:val"),
        "Heading1"
    );
    assert_eq!(read(&fs, b"/input.html"), input.as_bytes());
}

#[test]
fn signed_and_invalid_ordinals_are_bounded() {
    let input = "<ol start='-2'><li>Negative</li><li value='0'>Zero</li><li>One</li></ol><ol start='invalid'><li>Default</li><li value='999999999999999999999'>Next</li></ol><ol start='2147483647'><li>Max</li></ol>";
    let (fs, mut shell) = setup(input, usize::MAX);
    document(
        &fs,
        &mut shell,
        &[
            ("Negative", Some((0, Some(-2)))),
            ("Zero", Some((0, Some(0)))),
            ("One", Some((0, Some(1)))),
            ("Default", Some((0, Some(1)))),
            ("Next", Some((0, Some(2)))),
            ("Max", Some((0, Some(i32::MAX)))),
        ],
    );
}

#[test]
fn text_exports_keep_correct_visible_labels() {
    let (fs, mut shell) = setup(VALUE, usize::MAX);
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
        for text in ["1. One", "5. Five", "6. Six"] {
            assert!(output.contains(text), "{format}: {output}");
        }
    }
}

#[test]
fn docx_readback_and_pdf_keep_visible_labels() {
    for (input, labels) in [
        (START, vec!["3. Third", "4. Fourth"]),
        (VALUE, vec!["1. One", "5. Five", "6. Six"]),
    ] {
        let (fs, mut shell) = setup(input, usize::MAX);
        for command in [
            COMMAND,
            "soffice --convert-to txt --outdir /readback /output/input.docx",
            "soffice --convert-to pdf --outdir /pdf /input.html",
            "pdftotext /pdf/input.pdf /pdf/input.txt",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
        }
        for path in [b"/readback/input.txt".as_slice(), b"/pdf/input.txt"] {
            let bytes = read(&fs, path);
            let text = String::from_utf8(bytes).unwrap();
            for label in &labels {
                assert!(text.contains(label), "{text}");
            }
        }
    }
}

#[test]
fn numbering_limits_and_cancellation_preserve_files() {
    // Many restarts exercise numbering metadata growth as well as paragraph growth.
    let large = format!("<ol>{}</ol>", "<li value='5'>Item</li>".repeat(128));
    for failure in [
        "generation",
        "numbering",
        "package",
        "input",
        "output",
        "filesystem",
        "cancel",
    ] {
        let input = if failure == "package" { START } else { &large };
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
            "numbering" => limits.max_input_bytes = 30000,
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
                if matches!(failure, "generation" | "numbering" | "package") {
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
