use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 50_000_000;
const CHECKLIST: &[u8] = include_bytes!("fixtures/checklist.xlsx");
const VML_CHECKLIST: &[u8] = include_bytes!("fixtures/vml-checklist.xlsx");

#[test]
fn checkbox_forms_fail_explicitly_before_a_lossy_save() {
    for source in [CHECKLIST, VML_CHECKLIST] {
        let error = Spreadsheet::import_xlsx(source, LIMIT)
            .err()
            .expect("unsupported checkbox must not disappear on save");
        assert!(error.contains("form controls"), "{error}");
    }
}

#[test]
fn legacy_checkbox_without_enhanced_control_properties_is_still_rejected() {
    let mut parts = parse_zip_archive(VML_CHECKLIST).unwrap();
    let rels = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/_rels/sheet1.xml.rels")
        .unwrap();
    rels.content = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/></Relationships>"#.to_vec();
    let error = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
        .err()
        .expect("legacy checkbox must not disappear on save");
    assert!(error.contains("form controls"), "{error}");
}

#[test]
fn column_dimensions_ignore_nested_drawing_coordinates() {
    let book = Spreadsheet::new();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    sheet.content = br#"<s:worksheet xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><s:cols><s:col min="2" max="3" width="20" hidden="1"/></s:cols><s:cols><s:col min="5" max="5" width="25"/></s:cols><s:sheetData/><s:extLst><s:ext uri="test"><xdr:from><xdr:col>1</xdr:col></xdr:from><xdr:cols><xdr:col>3</xdr:col></xdr:cols></s:ext></s:extLst></s:worksheet>"#.to_vec();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert_eq!(book.sheets[0].columns.len(), 3);
    for column in [1, 2] {
        assert!(book.sheets[0].columns[&column].hidden);
        assert!(book.sheets[0].columns[&column].size.unwrap() > 0.);
    }
}

#[test]
fn invalid_worksheet_column_dimensions_remain_errors() {
    let mut parts = parse_zip_archive(&Spreadsheet::new().export_xlsx(LIMIT).unwrap()).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    sheet.content = br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="0" max="3"/></cols><sheetData/></worksheet>"#.to_vec();
    let error = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
        .err()
        .unwrap();
    assert_eq!(error, "Invalid XLSX column range");
}

#[test]
fn legacy_comment_boxes_still_survive_editing_and_saving() {
    let mut parts = parse_zip_archive(VML_CHECKLIST).unwrap();
    let vml = parts.iter_mut().find(|p| p.name.ends_with(".vml")).unwrap();
    vml.content = String::from_utf8(vml.content.clone())
        .unwrap()
        .replace("ObjectType=\"Checkbox\"", "ObjectType=\"Note\"")
        .into_bytes();
    let rels = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/_rels/sheet1.xml.rels")
        .unwrap();
    rels.content = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/><Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/></Relationships>"#.to_vec();
    let mut comments = parts.remove(
        parts
            .iter()
            .position(|p| p.name == "xl/ctrlProps/ctrlProp1.xml")
            .unwrap(),
    );
    comments.name = "xl/comments1.xml".into();
    comments.content = br#"<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Reviewer</author></authors><commentList><comment ref="A1" authorId="0"><text><t>Keep this note</t></text></comment></commentList></comments>"#.to_vec();
    parts.push(comments);
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "2")], LIMIT).unwrap();
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(book.sheets[0].comments.len(), 1);
    assert_eq!(book.sheets[0].comments[0].author, "Reviewer");
    assert_eq!(book.sheets[0].comments[0].runs[0].text, "Keep this note");
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "2");
}

#[test]
fn unresolved_legacy_drawings_cannot_bypass_rejection() {
    for (before, after) in [
        ("Id=\"rId2\"", "Id=\"missing\""),
        ("Id=\"rId2\"", "TargetMode=\"External\" Id=\"rId2\""),
        ("relationships/vmlDrawing", "relationships/image"),
        ("../drawings/vmlDrawing1.vml", "../drawings/missing.vml"),
    ] {
        let mut parts = parse_zip_archive(VML_CHECKLIST).unwrap();
        let rels = parts
            .iter_mut()
            .find(|p| p.name == "xl/worksheets/_rels/sheet1.xml.rels")
            .unwrap();
        let source = String::from_utf8(rels.content.clone()).unwrap();
        assert!(source.contains(before));
        rels.content = source.replace(before, after).into_bytes();
        let error = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
            .err()
            .unwrap();
        assert!(error.contains("form controls"), "{before}: {error}");
    }
}

#[test]
fn enhanced_control_on_later_sheet_is_rejected_without_vml() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Checklist").unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    sheet.content = br#"<s:worksheet xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><s:sheetData/><s:controls><s:control name="Check Box 1" shapeId="1025"/></s:controls></s:worksheet>"#.to_vec();
    let error = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
        .err()
        .unwrap();
    assert!(
        error.contains("form controls") && error.contains("Checklist"),
        "{error}"
    );
}
