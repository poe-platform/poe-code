use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 50_000_000;
// One tracked A1 replacement, derived from LibreOffice core (MPL-2.0):
// sc/qa/unit/data/xlsx/change-tracking.xlsx at ea13a92b008ac0ae7806f4eccc605659261fed3b.
const SOURCE: &[u8] = include_bytes!("../fixtures/change-tracking.xlsx");

fn part(bytes: &[u8], name: &str) -> String {
    let entry = parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .find(|part| part.name == name)
        .unwrap_or_else(|| panic!("Missing {name}"));
    String::from_utf8(entry.content).unwrap()
}

#[test]
fn tracked_values_and_relationships_survive_editor_and_json_roundtrips() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for cycle in 0..3 {
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "cell3");
        if cycle == 1 {
            book.edit(&[(0, 1, 0, "unrelated edit")], LIMIT).unwrap();
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        }
        let saved = book.export_xlsx(LIMIT).unwrap();
        for name in ["revisionHeaders.xml", "revisionLog1.xml", "userNames.xml"] {
            let name = format!("xl/revisions/{name}");
            assert_eq!(part(&saved, &name), part(SOURCE, &name));
        }
        let rels = part(&saved, "xl/_rels/workbook.xml.rels");
        assert!(rels.contains("/revisionHeaders\""));
        assert!(rels.contains("Target=\"revisions/revisionHeaders.xml\""));
        assert!(rels.contains("/usernames\""));
        let rels = part(&saved, "xl/revisions/_rels/revisionHeaders.xml.rels");
        assert!(rels.contains("Id=\"rId1\""));
        assert!(rels.contains("/revisionLog\""));
        assert!(rels.contains("Target=\"revisionLog1.xml\""));
        let types = part(&saved, "[Content_Types].xml");
        for kind in ["revisionHeaders", "revisionLog", "userNames"] {
            assert!(types.contains(&format!("spreadsheetml.{kind}+xml")));
        }
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    }
    assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "unrelated edit");
}

#[test]
fn revision_parts_follow_relationships_and_keep_original_sheet_ids() {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    for entry in &mut parts {
        if entry.name == "xl/workbook.xml" {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("sheetId=\"1\"", "sheetId=\"7\"")
                .into_bytes();
        } else if entry.name == "xl/revisions/revisionHeaders.xml" {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("val=\"1\"", "val=\"7\"")
                .replace("maxSheetId=\"2\"", "maxSheetId=\"8\"")
                .into_bytes();
        }
        if entry.name == "xl/_rels/workbook.xml.rels" {
            entry.content = String::from_utf8(entry.content.clone())
                .unwrap()
                .replace("revisions/", "../history/")
                .into_bytes();
        }
        if let Some(suffix) = entry.name.strip_prefix("xl/revisions/") {
            entry.name = format!("history/{suffix}");
        }
    }
    let source = serialize_zip_archive(&parts);
    let mut book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    book.rename_sheet(0, "Renamed", LIMIT).unwrap();
    book.add_sheet("New").unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let workbook = part(&saved, "xl/workbook.xml");
    assert!(workbook.contains("name=\"Renamed\" sheetId=\"7\""));
    assert!(workbook.contains("name=\"New\" sheetId=\"9\""));
    assert_eq!(
        part(&saved, "xl/revisions/revisionHeaders.xml"),
        part(&source, "history/revisionHeaders.xml")
    );
    assert_eq!(
        part(&saved, "xl/revisions/revisionLog1.xml"),
        part(SOURCE, "xl/revisions/revisionLog1.xml")
    );
}

#[test]
fn missing_revision_log_is_an_error_instead_of_silent_history_loss() {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    parts.retain(|part| part.name != "xl/revisions/revisionLog1.xml");
    let result = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT);
    assert!(
        result.is_err(),
        "missing tracked changes must not be discarded"
    );
}

#[test]
fn sheet_deletion_does_not_reassign_historical_ids() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.add_sheet("Keep").unwrap();
    book.delete_sheet(0, LIMIT).unwrap();
    book.add_sheet("Sheet1").unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let workbook = part(&saved, "xl/workbook.xml");
    assert!(workbook.contains("name=\"Keep\" sheetId=\"3\""));
    assert!(workbook.contains("name=\"Sheet1\" sheetId=\"4\""));
    assert_eq!(
        part(&saved, "xl/revisions/revisionLog1.xml"),
        part(SOURCE, "xl/revisions/revisionLog1.xml")
    );
}

#[test]
fn revision_history_obeys_import_json_and_output_limits() {
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    assert!(Spreadsheet::import_xlsx(SOURCE, 4096).is_err());
    assert!(Spreadsheet::from_json(&book.to_json(), 4096).is_err());
    assert!(book.export_xlsx(4096).is_err());
}

#[test]
fn missing_and_external_revision_relationships_are_rejected() {
    for (name, from, to) in [
        (
            "xl/revisions/revisionHeaders.xml",
            "ns1:id=\"rId1\"",
            "ns1:id=\"missing\"",
        ),
        (
            "xl/revisions/_rels/revisionHeaders.xml.rels",
            "Target=\"revisionLog1.xml\"",
            "Target=\"https://example.org/history.xml\" TargetMode=\"External\"",
        ),
    ] {
        let mut parts = parse_zip_archive(SOURCE).unwrap();
        let entry = parts.iter_mut().find(|part| part.name == name).unwrap();
        entry.content = String::from_utf8(entry.content.clone())
            .unwrap()
            .replace(from, to)
            .into_bytes();
        assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    }
}

#[test]
fn empty_tracking_history_does_not_require_a_log_relationship_part() {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    parts.retain(|part| {
        !matches!(
            part.name.as_str(),
            "xl/revisions/revisionLog1.xml" | "xl/revisions/_rels/revisionHeaders.xml.rels"
        )
    });
    let headers = parts
        .iter_mut()
        .find(|part| part.name == "xl/revisions/revisionHeaders.xml")
        .unwrap();
    headers.content =
        br#"<headers xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>"#.to_vec();
    let source = serialize_zip_archive(&parts);
    let book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(
        part(&saved, "xl/revisions/revisionHeaders.xml"),
        part(&source, "xl/revisions/revisionHeaders.xml")
    );
}
