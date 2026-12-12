use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
use std::collections::BTreeMap;

const LIMIT: usize = 50_000_000;
const ORDER: &[u8] = include_bytes!("fixtures/xml-mapped-order.xlsx");

fn parts(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .map(|part| (part.name, part.content))
        .collect()
}

#[test]
fn saving_order_preserves_xml_export_mapping_and_edited_value() {
    let original = parts(ORDER);
    let mut book = Spreadsheet::import_xlsx(ORDER, LIMIT).unwrap();
    for value in ["INV-204", "INV-205"] {
        if value == "INV-205" {
            book.edit(&[(0, 0, 0, value)], LIMIT).unwrap();
        }
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        let output = parts(&saved);
        for path in ["xl/xmlMaps.xml", "xl/tables/tableSingleCells1.xml"] {
            assert_eq!(
                output.get(path),
                original.get(path),
                "lost XML export part {path}"
            );
        }
        for (path, kind, target) in [
            ("xl/_rels/workbook.xml.rels", "xmlMaps", "xmlMaps.xml"),
            (
                "xl/worksheets/_rels/sheet1.xml.rels",
                "tableSingleCells",
                "../tables/tableSingleCells1.xml",
            ),
        ] {
            let xml = std::str::from_utf8(&output[path]).unwrap();
            assert!(xml.contains(&format!("/relationships/{kind}\"")), "{xml}");
            assert!(xml.contains(&format!("Target=\"{target}\"")), "{xml}");
        }
        let types = std::str::from_utf8(&output["[Content_Types].xml"]).unwrap();
        assert!(types.contains("spreadsheetml.tableSingleCells+xml"));
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), value);
    }
}

fn modified(change: impl Fn(&mut safe_bash_rust::commands::archive::TarEntry)) -> Vec<u8> {
    let mut entries = parse_zip_archive(ORDER).unwrap();
    for entry in &mut entries {
        change(entry);
    }
    safe_bash_rust::commands::codecs::serialize_zip_archive(&entries)
}

#[test]
fn mapping_parts_follow_relationship_targets_and_sheet_identity() {
    let source = modified(|entry| {
        if entry.name.ends_with(".rels") {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("Target=\"xmlMaps.xml\"", "Target=\"/mapping/schema.xml\"")
                .replace("../tables/tableSingleCells1.xml", "../../mapping/cells.xml")
                .into_bytes();
        }
        entry.name = match entry.name.as_str() {
            "xl/xmlMaps.xml" => "mapping/schema.xml".into(),
            "xl/tables/tableSingleCells1.xml" => "mapping/cells.xml".into(),
            _ => entry.name.clone(),
        };
    });
    let mut book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    book.add_sheet("Other").unwrap();
    book.rename_sheet(0, "Renamed", LIMIT).unwrap();
    book.sheets.swap(0, 1);
    let saved = parts(&book.export_xlsx(LIMIT).unwrap());
    assert_eq!(
        saved.get("xl/xmlMaps.xml"),
        parts(ORDER).get("xl/xmlMaps.xml")
    );
    assert!(!saved.contains_key("xl/tables/tableSingleCells1.xml"));
    assert_eq!(
        saved.get("xl/tables/tableSingleCells2.xml"),
        parts(ORDER).get("xl/tables/tableSingleCells1.xml")
    );
    assert!(
        std::str::from_utf8(&saved["xl/worksheets/_rels/sheet2.xml.rels"])
            .unwrap()
            .contains("../tables/tableSingleCells2.xml")
    );
}

#[test]
fn malformed_or_missing_mapping_parts_are_rejected() {
    for path in ["xl/xmlMaps.xml", "xl/tables/tableSingleCells1.xml"] {
        for content in ["", "<wrong/>", "<broken>"] {
            let source = modified(|entry| {
                if entry.name == path {
                    entry.content = content.as_bytes().to_vec();
                }
            });
            assert!(
                Spreadsheet::import_xlsx(&source, LIMIT).is_err(),
                "accepted {path}: {content}"
            );
        }
        let mut entries = parse_zip_archive(ORDER).unwrap();
        entries.retain(|entry| entry.name != path);
        assert!(
            Spreadsheet::import_xlsx(
                &safe_bash_rust::commands::codecs::serialize_zip_archive(&entries),
                LIMIT
            )
            .is_err()
        );
    }
}

#[test]
fn external_mapping_relationships_are_not_imported() {
    let source = modified(|entry| {
        if entry.name.ends_with(".rels") {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace(
                    "Target=\"xmlMaps.xml\"",
                    "TargetMode=\"External\" Target=\"xmlMaps.xml\"",
                )
                .replace(
                    "Target=\"../tables/tableSingleCells1.xml\"",
                    "TargetMode=\"External\" Target=\"../tables/tableSingleCells1.xml\"",
                )
                .into_bytes();
        }
    });
    let mut book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    assert!(book.options.xml_maps.is_none());
    assert!(
        book.sheets
            .iter()
            .all(|sheet| sheet.single_xml_cells.is_none())
    );
    assert_eq!(parts(&book.export_xlsx(LIMIT).unwrap()), parts(&source));

    // Source parts remain in unchanged exports, but ignored mappings are absent from the model.
    book.source_package = None;
    let saved = parts(&book.export_xlsx(LIMIT).unwrap());
    assert!(!saved.contains_key("xl/xmlMaps.xml"));
    assert!(!saved.contains_key("xl/tables/tableSingleCells1.xml"));
}

#[test]
fn apache_poi_custom_xml_mappings_survive_repeated_saves() {
    // Apache POI (Apache-2.0), test-data/spreadsheet/CustomXMLMappings.xlsx.
    let source = include_bytes!("fixtures/poi-xml-mappings.xlsx");
    let original = parts(source);
    let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
    for _ in 0..2 {
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        let output = parts(&saved);
        for path in ["xl/xmlMaps.xml", "xl/tables/tableSingleCells1.xml"] {
            assert_eq!(output.get(path), original.get(path), "lost {path}");
        }
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "ro");
        assert_eq!(book.display(0, 0, 7, LIMIT).unwrap(), "aa");
    }
}

#[test]
fn mapping_parts_respect_export_limits() {
    let mut book = Spreadsheet::new();
    book.options.xml_maps = Some(" ".repeat(100_001));
    assert!(book.export_xlsx(100_000).is_err());
    book.options.xml_maps = None;
    book.sheets[0].single_xml_cells = Some(" ".repeat(100_001));
    assert!(book.export_xlsx(100_000).is_err());
}
