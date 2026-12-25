use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// XlsxWriter 3.2.5 input. Recorded LibreOffice 27.2.0.0.alpha0 result
// (7528c0d406012e10c6ce34c3f24bf277302ec695, WASM port v0.2.0):
// B2: text:a href="https://example.invalid/audit", displayed text="Audit link".
// References are never executed by this test.
const SOURCE: &[u8] = include_bytes!("fixtures/hyperlink.xlsx");

fn convert(source: &[u8]) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/hyperlink.xlsx",
        source,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("ssconvert /hyperlink.xlsx /output.ods").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let result = shell.exec("unzip -p /output.ods content.xml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

fn links(nodes: &[Node]) -> Vec<&Element> {
    let mut result = Vec::new();
    for node in nodes {
        if let Node::Element(element) = node {
            if element.tag == "text:a" {
                result.push(element);
            }
            result.extend(links(&element.children));
        }
    }
    result
}

fn text(nodes: &[Node]) -> String {
    let mut result = String::new();
    for node in nodes {
        match node {
            Node::Text(value, _) => result.push_str(value),
            Node::Element(element) if element.tag == "text:s" => result.push(' '),
            Node::Element(element) => result.push_str(&text(&element.children)),
            _ => {}
        }
    }
    result
}

#[test]
fn xlsx_to_ods_preserves_recorded_external_hyperlink() {
    let content = convert(SOURCE);
    let document = xml::parse(&content, None, None).unwrap();
    let links = links(&document.nodes);
    assert_eq!(links.len(), 1, "external cell hyperlink was discarded");
    assert!(
        links[0]
            .attrs
            .contains(&("xlink:href".into(), "https://example.invalid/audit".into()))
    );
    assert_eq!(text(&links[0].children), "Audit link");
}

fn with_hyperlink(range: &str, target: &str, relationship_type: &str) -> Vec<u8> {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let worksheet = format!(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Plain</t></is></c></row><row r="2"><c r="B2" t="inlineStr"><is><t>Audit &amp; &lt;link&gt;</t></is></c><c r="C2" t="inlineStr"><is><t>Second</t></is></c></row></sheetData><hyperlinks><hyperlink ref="{range}" r:id="external" location="section" tooltip="Open &amp; inspect" display="Ignored metadata label"/></hyperlinks></worksheet>"#
    );
    let relationships = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{relationship_type}" Target="{target}" TargetMode="External"/></Relationships>"#
    );
    let mut entries = parse_zip_archive(SOURCE).unwrap();
    for entry in &mut entries {
        match entry.name.as_str() {
            "xl/worksheets/sheet1.xml" => entry.content = worksheet.as_bytes().to_vec(),
            "xl/worksheets/_rels/sheet1.xml.rels" => {
                entry.content = relationships.as_bytes().to_vec()
            }
            _ => {}
        }
    }
    serialize_zip_archive(&entries)
}

#[test]
fn external_ranges_preserve_escaped_targets_tooltips_and_cell_text_without_expansion() {
    for (range, target, expected) in [
        (
            "B2:C2",
            "https://example.invalid/?a=1&amp;b=&quot;two&quot;",
            "https://example.invalid/?a=1&b=\"two\"#section",
        ),
        (
            "B2:XFD1048576",
            "file:///private/report.xlsx",
            "file:///private/report.xlsx#section",
        ),
        (
            "B2:C2",
            "mailto:audit@example.invalid",
            "mailto:audit@example.invalid#section",
        ),
    ] {
        let content = convert(&with_hyperlink(range, target, "hyperlink"));
        assert!(content.len() < 20_000, "hyperlink range was expanded");
        let document = xml::parse(&content, None, None).unwrap();
        let links = links(&document.nodes);
        assert_eq!(links.len(), 2);
        for link in &links {
            assert!(link.attrs.contains(&("xlink:href".into(), expected.into())));
            assert!(
                link.attrs
                    .contains(&("office:title".into(), "Open & inspect".into()))
            );
        }
        assert_eq!(text(&links[0].children), "Audit & <link>");
        assert_eq!(text(&links[1].children), "Second");
    }
}

#[test]
fn unrelated_external_relationship_does_not_become_a_cell_hyperlink() {
    let content = convert(&with_hyperlink(
        "B2:C2",
        "https://example.invalid/",
        "image",
    ));
    let document = xml::parse(&content, None, None).unwrap();
    assert!(links(&document.nodes).is_empty());
    assert!(text(&document.nodes).contains("Audit & <link>"));
}
