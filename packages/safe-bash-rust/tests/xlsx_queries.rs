use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use std::collections::BTreeMap;
const LIMIT: usize = 50_000_000;
const SOURCE: &[u8] = include_bytes!("fixtures/query-shipments.xlsx");
fn parts(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .map(|p| (p.name, p.content))
        .collect()
}
#[test]
fn shipment_query_survives_edits_json_and_repeated_saves() {
    let original = parts(SOURCE);
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for quantity in ["40", "60"] {
        book.edit(&[(0, 1, 1, quantity)], LIMIT).unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        let output = parts(&saved);
        for path in ["xl/connections.xml", "xl/queryTables/queryTable1.xml"] {
            assert_eq!(output.get(path), original.get(path), "lost {path}");
        }
        for (path, kind, target) in [
            (
                "xl/_rels/workbook.xml.rels",
                "connections",
                "connections.xml",
            ),
            (
                "xl/tables/_rels/table1.xml.rels",
                "queryTable",
                "../queryTables/queryTable1.xml",
            ),
        ] {
            let xml = std::str::from_utf8(&output[path]).unwrap();
            assert!(xml.contains(&format!("/relationships/{kind}\"")), "{xml}");
            assert!(xml.contains(&format!("Target=\"{target}\"")), "{xml}");
        }
        let table = std::str::from_utf8(&output["xl/tables/table1.xml"]).unwrap();
        assert!(table.contains("tableType=\"queryTable\""), "{table}");
        for id in [1, 2] {
            assert!(
                table.contains(&format!("queryTableFieldId=\"{id}\"")),
                "{table}"
            );
        }
        let types = std::str::from_utf8(&output["[Content_Types].xml"]).unwrap();
        for kind in ["connections", "queryTable"] {
            assert!(types.contains(&format!("spreadsheetml.{kind}+xml")));
        }
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), quantity);
    }
}

#[test]
fn query_parts_follow_relationships_and_preserve_nonsequential_column_ids() {
    let mut entries = parse_zip_archive(SOURCE).unwrap();
    for entry in &mut entries {
        if entry.name == "[Content_Types].xml" {
            let mut content = String::from_utf8(entry.content.clone()).unwrap();
            let document = xml::parse(&content, None, None).unwrap();
            let mut relocated_overrides = 0;
            for node in &document.nodes {
                let Node::Element(root) = node else { continue };
                for node in &root.children {
                    let Node::Element(element) = node else {
                        continue;
                    };
                    if element.tag.rsplit(':').next() != Some("Override") {
                        continue;
                    }
                    for (key, value) in &element.attrs {
                        if key != "PartName" {
                            continue;
                        }
                        let relocated = match value.as_str() {
                            "/xl/connections.xml" => "/data/source.xml",
                            "/xl/queryTables/queryTable1.xml" => "/data/query.xml",
                            _ => continue,
                        };
                        let updated = content.replace(
                            &format!("PartName=\"{value}\""),
                            &format!("PartName=\"{relocated}\""),
                        );
                        assert_ne!(updated, content);
                        content = updated;
                        relocated_overrides += 1;
                    }
                }
            }
            assert_eq!(relocated_overrides, 2);
            entry.content = content.into_bytes();
        }
        if entry.name.ends_with(".rels") {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("Target=\"connections.xml\"", "Target=\"/data/source.xml\"")
                .replace("../queryTables/queryTable1.xml", "../../data/query.xml")
                .into_bytes();
        }
        if entry.name == "xl/tables/table1.xml" {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("tableColumn id=\"2\"", "tableColumn id=\"9\"")
                .into_bytes();
        }
        if entry.name == "xl/queryTables/queryTable1.xml" {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("tableColumnId=\"2\"", "tableColumnId=\"9\"")
                .into_bytes();
        }
        entry.name = match entry.name.as_str() {
            "xl/connections.xml" => "data/source.xml".into(),
            "xl/queryTables/queryTable1.xml" => "data/query.xml".into(),
            _ => entry.name.clone(),
        };
    }
    let source = safe_bash_rust::commands::codecs::serialize_zip_archive(&entries);
    let original = parts(&source);
    let mut book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    assert_eq!(
        book.options.connections.as_ref().unwrap().as_bytes(),
        original["data/source.xml"]
    );
    let query = book.options.tables[0].query.as_ref().unwrap();
    assert_eq!(query.xml.as_bytes(), original["data/query.xml"]);
    assert_eq!(query.columns[&1], (9, Some(2)));
    assert_eq!(parts(&book.export_xlsx(LIMIT).unwrap()), original);

    // Unchanged exports retain the source package; select the model writer explicitly.
    book.source_package = None;
    let output = parts(&book.export_xlsx(LIMIT).unwrap());
    assert_eq!(
        output.get("xl/connections.xml"),
        parts(SOURCE).get("xl/connections.xml")
    );
    let table = std::str::from_utf8(&output["xl/tables/table1.xml"]).unwrap();
    assert!(
        table.contains("tableColumn id=\"9\" name=\"Units\" queryTableFieldId=\"2\""),
        "{table}"
    );
    assert!(
        std::str::from_utf8(&output["xl/queryTables/queryTable1.xml"])
            .unwrap()
            .contains("tableColumnId=\"9\"")
    );
}

#[test]
fn missing_or_malformed_query_parts_are_rejected() {
    for path in ["xl/connections.xml", "xl/queryTables/queryTable1.xml"] {
        for replacement in [None, Some("<wrong/>"), Some("<broken>")] {
            let mut entries = parse_zip_archive(SOURCE).unwrap();
            if let Some(content) = replacement {
                entries.iter_mut().find(|p| p.name == path).unwrap().content =
                    content.as_bytes().to_vec();
            } else {
                entries.retain(|p| p.name != path);
            }
            let source = safe_bash_rust::commands::codecs::serialize_zip_archive(&entries);
            assert!(
                Spreadsheet::import_xlsx(&source, LIMIT).is_err(),
                "accepted {path} {replacement:?}"
            );
        }
    }
}

#[test]
fn query_bindings_follow_inserted_columns_without_reusing_ids() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.edit_axis(0, true, 1, 1, LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let output = parts(&saved);
    let table = std::str::from_utf8(&output["xl/tables/table1.xml"]).unwrap();
    assert!(
        table.contains("id=\"2\" name=\"Units\" queryTableFieldId=\"2\""),
        "{table}"
    );
    book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 2, LIMIT).unwrap(), "40");
    let bindings = &book.options.tables[0].query.as_ref().unwrap().columns;
    assert_eq!(bindings[&2], (2, Some(2)));
    assert_eq!(bindings[&1].1, None);
    assert_ne!(bindings[&1].0, 2);
}

#[test]
fn query_parts_respect_export_limits() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.options.connections = Some(" ".repeat(100_001));
    assert!(book.export_xlsx(100_000).is_err());
    book.options.connections = None;
    book.options.tables[0].query.as_mut().unwrap().xml = " ".repeat(100_001);
    assert!(book.export_xlsx(100_000).is_err());
}
