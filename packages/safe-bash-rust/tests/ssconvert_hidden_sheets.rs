use office_package_rust::{
    write_zip_stored,
    xml::{self, Element, Node},
};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn elements<'a>(nodes: &'a [Node], name: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(element) = node {
            if element.tag.rsplit(':').next() == Some(name) {
                found.push(element);
            }
            found.extend(elements(&element.children, name));
        }
    }
    found
}

fn attr<'a>(element: &'a Element, name: &str) -> Option<&'a str> {
    element
        .attrs
        .iter()
        .find(|(key, _)| key.rsplit(':').next() == Some(name))
        .map(|(_, value)| value.as_str())
}

fn convert(extension: &str) -> Vec<u8> {
    // Minimized XLSX metadata from the independently authored XlsxWriter 3.2.5
    // case. Recorded LibreOffice 27.2.0.0.alpha0 XLSX rewrite: Audit Sheet stays
    // visible, Hidden retains state="hidden" (commit 7528c0d406012e10c6ce34c3f24bf277302ec695).
    // The explicit visible and veryHidden sheets additionally cover OOXML states.
    let workbook = br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Audit Sheet" sheetId="1" r:id="rId1"/><sheet name="Hidden" sheetId="2" r:id="rId2" state="hidden"/><sheet name="Visible" sheetId="3" r:id="rId3" state="visible"/><sheet name="Very Hidden" sheetId="4" r:id="rId4" state="veryHidden"/></sheets></workbook>"#;
    let relationships = format!(
        r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{}</Relationships>"#,
        (1..=4).map(|i| format!(r#"<Relationship Id="rId{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i}.xml"/>"#)).collect::<String>()
    );
    let worksheet = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Retained</t></is></c></row></sheetData></worksheet>"#;
    let input = write_zip_stored(&[
        ("_rels/.rels", br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="book" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#),
        ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#),
        ("xl/workbook.xml", workbook),
        ("xl/_rels/workbook.xml.rels", relationships.as_bytes()),
        ("xl/worksheets/sheet1.xml", worksheet),
        ("xl/worksheets/sheet2.xml", worksheet),
        ("xl/worksheets/sheet3.xml", worksheet),
        ("xl/worksheets/sheet4.xml", worksheet),
    ]);
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/hidden.xlsx",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let output = format!("/output.{extension}");
    let result = shell
        .exec(&format!("ssconvert /hidden.xlsx {output}"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/hidden.xlsx",
            &Default::default()
        ))
        .unwrap(),
        input
    );
    run_fuse_future(read_fuse_file(
        &fs.fuse(),
        output.as_bytes(),
        &Default::default(),
    ))
    .unwrap()
}

#[test]
fn xlsx_save_preserves_sheet_visibility_and_hidden_content() {
    let output = convert("xlsx");
    let book = Spreadsheet::import_xlsx(&output, 64 * 1024 * 1024).unwrap();
    let parts = parse_zip_archive(&output).unwrap();
    let workbook = parts.iter().find(|p| p.name == "xl/workbook.xml").unwrap();
    let document = xml::parse(std::str::from_utf8(&workbook.content).unwrap(), None, None).unwrap();
    let sheets = elements(&document.nodes, "sheet");
    assert_eq!(sheets.len(), 4);
    for (index, (name, state)) in [
        ("Audit Sheet", "visible"),
        ("Hidden", "hidden"),
        ("Visible", "visible"),
        ("Very Hidden", "veryHidden"),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(attr(sheets[index], "name"), Some(name));
        assert_eq!(
            attr(sheets[index], "state").unwrap_or("visible"),
            state,
            "{name}"
        );
        let part = parts
            .iter()
            .find(|p| p.name == format!("xl/worksheets/sheet{}.xml", index + 1))
            .unwrap();
        let text = std::str::from_utf8(&part.content).unwrap();
        assert_eq!(
            book.display(index, 0, 0, 64 * 1024 * 1024).unwrap(),
            "Retained"
        );
        let worksheet = xml::parse(text, None, None).unwrap();
        for protection in elements(&worksheet.nodes, "sheetProtection") {
            assert!(!matches!(attr(protection, "sheet"), Some("1" | "true")));
        }
    }
}

#[test]
fn xlsx_to_ods_preserves_sheet_display_and_hidden_content() {
    let parts = parse_zip_archive(&convert("ods")).unwrap();
    let content = parts.iter().find(|p| p.name == "content.xml").unwrap();
    let text = std::str::from_utf8(&content.content).unwrap();
    let document = xml::parse(text, None, None).unwrap();
    let tables = elements(&document.nodes, "table");
    let styles = elements(&document.nodes, "style");
    assert_eq!(tables.len(), 4);
    for (index, (name, display)) in [
        ("Audit Sheet", "true"),
        ("Hidden", "false"),
        ("Visible", "true"),
        ("Very Hidden", "false"),
    ]
    .into_iter()
    .enumerate()
    {
        let table = tables[index];
        assert_eq!(attr(table, "name"), Some(name));
        let style = styles
            .iter()
            .find(|s| attr(s, "name") == attr(table, "style-name"))
            .unwrap();
        let properties = elements(&style.children, "table-properties");
        assert_eq!(attr(properties[0], "display"), Some(display), "{name}");
        assert_eq!(elements(&table.children, "p").len(), 1);
        assert_ne!(attr(table, "protected"), Some("true"));
    }
    assert_eq!(text.matches("Retained").count(), 4);
}
