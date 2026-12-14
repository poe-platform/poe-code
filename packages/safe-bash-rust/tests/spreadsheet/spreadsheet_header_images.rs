use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
use std::collections::BTreeMap;
const LIMIT: usize = 64 * 1024 * 1024;
macro_rules! fixtures {($($n:literal),*) => {[$((stringify!($n), include_bytes!(concat!("../fixtures/header-images/header_image", stringify!($n), ".xlsx")).as_slice())),*]};}
fn element(bytes: &[u8]) -> Element {
    xml::parse(std::str::from_utf8(bytes).unwrap(), None, None)
        .unwrap()
        .nodes
        .into_iter()
        .find_map(|n| {
            if let Node::Element(e) = n {
                Some(e)
            } else {
                None
            }
        })
        .unwrap()
}
fn attr<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(k, _)| k.rsplit(':').next() == Some(name))
        .map(|(_, v)| v.as_str())
}
fn children(e: &Element) -> impl Iterator<Item = &Element> {
    e.children.iter().filter_map(|n| {
        if let Node::Element(e) = n {
            Some(e)
        } else {
            None
        }
    })
}
fn resolve(owner: &str, target: &str) -> String {
    let mut parts: Vec<_> = if target.starts_with('/') {
        Vec::new()
    } else {
        owner.split('/').collect()
    };
    if !parts.is_empty() {
        parts.pop();
    }
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    parts.join("/")
}
fn rel_path(owner: &str) -> String {
    let (dir, name) = owner.rsplit_once('/').unwrap();
    format!("{dir}/_rels/{name}.rels")
}
fn headers(bytes: &[u8]) -> Vec<(Vec<u8>, Vec<Vec<u8>>)> {
    let entries: BTreeMap<_, _> = parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .map(|e| (e.name, e.content))
        .collect();
    let mut result = Vec::new();
    for (name, bytes) in entries.iter().filter(|(n, _)| {
        (n.starts_with("xl/worksheets/") || n.starts_with("xl/chartsheets/")) && n.ends_with(".xml")
    }) {
        let sheet = element(bytes);
        for header in
            children(&sheet).filter(|e| e.tag.rsplit(':').next() == Some("legacyDrawingHF"))
        {
            let relations = element(&entries[&rel_path(name)]);
            let relation = children(&relations)
                .find(|r| attr(r, "Id") == attr(header, "id"))
                .unwrap();
            let path = resolve(name, attr(relation, "Target").unwrap());
            let rels = element(&entries[&rel_path(&path)]);
            let mut images = children(&rels)
                .filter(|r| attr(r, "Type").unwrap().ends_with("/image"))
                .map(|r| entries[&resolve(&path, attr(r, "Target").unwrap())].clone())
                .collect::<Vec<_>>();
            images.sort();
            result.push((entries[&path].clone(), images));
        }
    }
    result
}
#[test]
fn xlsxwriter_excel_header_images_survive_edits_and_json_reopening() {
    // Excel-authored comparison workbooks and assertions from XlsxWriter at
    // e31ec56d1532fe7c0fb476dd39f369041ca8efeb. See fixture NOTICE.md.
    for (name, source) in fixtures![
        01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22
    ] {
        let expected = headers(source);
        assert!(!expected.is_empty(), "fixture {name}");
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 0, 0, "Edited")], LIMIT).unwrap();
        let output = book.export_xlsx(LIMIT).unwrap();
        assert!(
            headers(&output) == expected,
            "header image graph changed in fixture {name}"
        );
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert!(
            headers(&reopened.export_xlsx(LIMIT).unwrap()) == expected,
            "header image graph changed on reopening {name}"
        );
    }
}

#[test]
fn chart_sheet_headers_keep_their_image_relationships() {
    let source = include_bytes!("../fixtures/header-images/header_image01.xlsx");
    let mut parts = parse_zip_archive(source).unwrap();
    for part in &mut parts {
        if part.name == "xl/worksheets/sheet1.xml" {
            part.content = br#"<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><headerFooter><oddHeader>&amp;L&amp;G</oddHeader></headerFooter><legacyDrawingHF r:id="rId1"/></chartsheet>"#.to_vec();
        } else if part.name == "xl/_rels/workbook.xml.rels" || part.name == "[Content_Types].xml" {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("/worksheet\"", "/chartsheet\"")
                .replace(".worksheet+xml", ".chartsheet+xml")
                .into_bytes();
        }
    }
    let source = serialize_zip_archive(&parts);
    let expected = headers(&source);
    let mut book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    book.rename_sheet(0, "Logo report", LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert!(headers(&output) == expected);
    Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
}

#[test]
fn broken_header_image_graphs_fail_before_import_can_drop_them() {
    let source = include_bytes!("../fixtures/header-images/header_image01.xlsx");
    for mode in ["missing", "duplicate", "external"] {
        let mut parts = parse_zip_archive(source).unwrap();
        match mode {
            "missing" => parts.retain(|p| !p.name.ends_with(".jpeg")),
            "duplicate" => {
                let sheet = parts
                    .iter_mut()
                    .find(|p| p.name == "xl/worksheets/sheet1.xml")
                    .unwrap();
                sheet.content = String::from_utf8(sheet.content.clone())
                    .unwrap()
                    .replace(
                        "</worksheet>",
                        r#"<legacyDrawingHF r:id="rId1"/></worksheet>"#,
                    )
                    .into_bytes();
            }
            _ => {
                let rels = parts
                    .iter_mut()
                    .find(|p| p.name == "xl/worksheets/_rels/sheet1.xml.rels")
                    .unwrap();
                rels.content = String::from_utf8(rels.content.clone())
                    .unwrap()
                    .replace("Target=", r#"TargetMode="External" Target="#)
                    .into_bytes();
            }
        }
        assert!(
            Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err(),
            "{mode}"
        );
    }
}
