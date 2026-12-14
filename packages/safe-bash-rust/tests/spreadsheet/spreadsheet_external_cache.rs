use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;
const SOURCE: &[u8] = include_bytes!("../../../xlsx-ast/src/fixtures/external-price-quote.xlsx");

#[test]
fn offline_quote_uses_external_price_after_edit_and_repeated_saves() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for units in [4, 5, 6] {
        book.edit(&[(0, 1, 1, &units.to_string())], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "120");
        assert_eq!(
            book.display(0, 2, 1, LIMIT).unwrap(),
            (120 * units).to_string()
        );
        let bytes = book.export_xlsx(LIMIT).unwrap();
        let parts = parse_zip_archive(&bytes).unwrap();
        let link = parts
            .iter()
            .find(|p| p.name == "xl/externalLinks/externalLink1.xml")
            .unwrap();
        let link = String::from_utf8_lossy(&link.content);
        assert!(link.contains("Catalog"), "{link}");
        assert!(link.contains("120"), "{link}");
        let rel = parts
            .iter()
            .find(|p| p.name == "xl/externalLinks/_rels/externalLink1.xml.rels")
            .unwrap();
        assert!(String::from_utf8_lossy(&rel.content).contains("prices.xlsx"));
        book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    }
}

fn with_cells(cells: &str, cache: &str) -> Vec<u8> {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    parts.iter_mut().find(|p| p.name == "xl/worksheets/sheet1.xml").unwrap().content = format!(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{cells}</sheetData></worksheet>"#
    ).into_bytes();
    parts.iter_mut().find(|p| p.name == "xl/externalLinks/externalLink1.xml").unwrap().content = format!(
        r#"<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><externalBook r:id="rId1"><sheetNames><sheetName val="Catalog"/></sheetNames><sheetDataSet><sheetData sheetId="0">{cache}</sheetData></sheetDataSet></externalBook></externalLink>"#
    ).into_bytes();
    safe_bash_rust::commands::codecs::serialize_zip_archive(&parts)
}

#[test]
fn external_cells_use_saved_cache_types_instead_of_stale_formula_results() {
    let bytes = with_cells(
        r#"<row r="1"><c r="A1"><f>'[1]CATALOG'!$A$1*4</f><v>999</v></c><c r="B1"><f>SUM([1]Catalog!A1:A2)</f><v>999</v></c><c r="C1"><f>[1]Catalog!B1</f><v>999</v></c><c r="D1"><f>[1]Catalog!C1</f><v>999</v></c><c r="E1"><f>[1]Catalog!D1</f><v>999</v></c><c r="F1"><f>[1]Catalog!E1</f><v>999</v></c></row>"#,
        r#"<row r="1"><cell r="A1" t="n"><v>120</v></cell><cell r="B1" t="str"><v>Price &amp; tax</v></cell><cell r="C1" t="b"><v>1</v></cell><cell r="D1" t="e"><v>#N/A</v></cell></row><row r="2"><cell r="A2" t="n"><v>7</v></cell></row>"#,
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    book.edit(&[(0, 5, 0, "1")], LIMIT).unwrap();
    for (column, expected) in ["480", "127", "Price & tax", "TRUE", "#N/A", "0"]
        .iter()
        .enumerate()
    {
        assert_eq!(book.display(0, 0, column, LIMIT).unwrap(), *expected);
    }
    let mut saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    saved.edit(&[(0, 5, 0, "2")], LIMIT).unwrap();
    assert_eq!(saved.display(0, 0, 0, LIMIT).unwrap(), "480");
}

#[test]
fn shared_external_references_keep_relative_rows() {
    let bytes = with_cells(
        r#"<row r="1"><c r="B1"><f t="shared" si="0" ref="B1:B2">[1]Catalog!A1*2</f><v>999</v></c></row><row r="2"><c r="B2"><f t="shared" si="0"/><v>999</v></c></row>"#,
        r#"<row r="1"><cell r="A1"><v>120</v></cell></row><row r="2"><cell r="A2"><v>7</v></cell></row>"#,
    );
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    book.edit(&[(0, 5, 0, "1")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "240");
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "14");
}

#[test]
fn external_cache_ranges_obey_limits_and_missing_links_are_errors() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    assert!(
        book.edit(&[(0, 0, 1, "=SUM([1]Catalog!A1:XFD1048576)")], 100_000)
            .is_err()
    );
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "120");
    assert!(book.export_xlsx(100).is_err());
    book.edit(&[(0, 0, 1, "=[2]Catalog!A1")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "#REF!");
}

// Excel's base-path relationship types are documented in MS-OI29500, 2.1.13:
// https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/69a5e5d3-7894-49c2-99d7-db87b61f4302
#[test]
fn excel_base_paths_keep_offline_values_and_relationships_after_edits() {
    for kind in [
        "xlStartup",
        "xlAlternateStartup",
        "xlLibrary",
        "xlPathMissing",
    ] {
        let mut parts = parse_zip_archive(SOURCE).unwrap();
        let relationships = parts
            .iter_mut()
            .find(|p| p.name == "xl/externalLinks/_rels/externalLink1.xml.rels")
            .unwrap();
        relationships.content = String::from_utf8(relationships.content.clone()).unwrap()
            .replace("http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath",
                &format!("http://schemas.microsoft.com/office/2006/relationships/xlExternalLinkPath/{kind}"))
            .into_bytes();
        let expected = relationships.content.clone();
        let bytes = safe_bash_rust::commands::codecs::serialize_zip_archive(&parts);
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT)
            .unwrap_or_else(|error| panic!("{kind}: {error}"));
        for units in [4, 5] {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            book.source_package = None;
            book.edit(&[(0, 1, 1, &units.to_string())], LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "120", "{kind}");
            assert_eq!(
                book.display(0, 2, 1, LIMIT).unwrap(),
                (120 * units).to_string(),
                "{kind}"
            );
            let bytes = book.export_xlsx(LIMIT).unwrap();
            let saved = parse_zip_archive(&bytes).unwrap();
            assert_eq!(
                saved
                    .iter()
                    .find(|p| p.name == "xl/externalLinks/_rels/externalLink1.xml.rels")
                    .unwrap()
                    .content,
                expected,
                "{kind}"
            );
            book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        }
    }
}

#[test]
fn special_paths_still_require_matching_external_relationships() {
    for (old, new) in [
        ("TargetMode=\"External\"", "TargetMode=\"Internal\""),
        ("Id=\"rId1\"", "Id=\"other\""),
        ("Target=\"prices.xlsx\"", "Target=\"\""),
    ] {
        let mut parts = parse_zip_archive(SOURCE).unwrap();
        let relationships = parts
            .iter_mut()
            .find(|p| p.name == "xl/externalLinks/_rels/externalLink1.xml.rels")
            .unwrap();
        let source = String::from_utf8(relationships.content.clone()).unwrap();
        assert!(source.contains(old));
        relationships.content = source.replace(old, new)
            .replace("http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath",
                "http://schemas.microsoft.com/office/2006/relationships/xlExternalLinkPath/xlStartup")
            .into_bytes();
        let bytes = safe_bash_rust::commands::codecs::serialize_zip_archive(&parts);
        assert!(Spreadsheet::import_xlsx(&bytes, LIMIT).is_err(), "{new}");
    }
}
