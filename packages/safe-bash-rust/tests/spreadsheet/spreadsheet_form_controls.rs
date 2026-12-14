use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 50_000_000;
const CHECKLIST: &[u8] = include_bytes!("../fixtures/checklist.xlsx");
const VML_CHECKLIST: &[u8] = include_bytes!("../fixtures/vml-checklist.xlsx");

#[test]
fn checkbox_forms_survive_json_edits_and_excel_downloads() {
    for (source, enhanced) in [(CHECKLIST, true), (VML_CHECKLIST, false)] {
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(book.sheets[0].controls.is_some(), enhanced);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
        book.edit(&[(0, 20, 10, "An unrelated edit")], LIMIT)
            .unwrap();
        let saved = book.to_json();
        let reopened = Spreadsheet::from_json(&saved, LIMIT).unwrap();
        let bytes = reopened.export_xlsx(LIMIT).unwrap();
        let next = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert!(
            matches!(next.cell(0, 20, 10).unwrap().value.as_ref(), Some(safe_bash_rust::commands::spreadsheet::Value::Text(s)) if s == "An unrelated edit")
        );
        let parts = parse_zip_archive(&bytes).unwrap();
        assert!(parts.iter().any(|p| p.name.ends_with(".vml")
            && String::from_utf8_lossy(&p.content).contains("Checkbox")));
        if enhanced {
            assert!(parts.iter().any(|p| {
                String::from_utf8_lossy(&p.content).contains("<formControlPr")
                    && String::from_utf8_lossy(&p.content).contains("CheckBox")
            }));
        }
    }
}

#[test]
fn legacy_checkbox_without_enhanced_control_properties_is_retained() {
    let mut parts = parse_zip_archive(VML_CHECKLIST).unwrap();
    let rels = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/_rels/sheet1.xml.rels")
        .unwrap();
    rels.content = br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/></Relationships>"#.to_vec();
    // A VML-only worksheet has no modern control binding.
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let xml = String::from_utf8(sheet.content.clone()).unwrap();
    let start = xml.find("<controls");
    if let Some(start) = start {
        let end = xml[start..].find("</controls>").unwrap() + start + "</controls>".len();
        sheet.content = format!("{}{}", &xml[..start], &xml[end..]).into_bytes();
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    book.edit(&[(0, 20, 10, "Still editable")], LIMIT).unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&bytes).unwrap();
    assert!(
        parts.iter().any(|p| p.name.ends_with(".vml")
            && String::from_utf8_lossy(&p.content).contains("Checkbox"))
    );
    Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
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
        .replace(
            "</x:ClientData>",
            "<x:Row>0</x:Row><x:Column>0</x:Column></x:ClientData>",
        )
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
fn enhanced_control_on_later_sheet_requires_its_declared_relationship() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Checklist").unwrap();
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    sheet.content = br#"<s:worksheet xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><s:sheetData/><s:controls><s:control xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="missing" name="Check Box 1" shapeId="1025"/></s:controls></s:worksheet>"#.to_vec();
    let error = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT)
        .err()
        .unwrap();
    assert!(error.contains("relationship"), "{error}");
}

// Original LibreOffice core fixtures and assertions from
// sc/qa/unit/subsequent_export_test4.cxx (testCheckboxFormControl*XlsxExport),
// revision d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a. MPL-2.0:
// ../src/commands/spreadsheet/LICENSE.LibreOffice.
const LO_CHECKBOX: &[u8] = include_bytes!("../fixtures/libreoffice-checkbox-form-control.xlsx");
const LO_FONT: &[u8] = include_bytes!("../fixtures/libreoffice-checkbox-form-control-font.xlsx");
const LO_ALIGN: &[u8] = include_bytes!("../fixtures/libreoffice-checkbox-form-control-align.xlsx");

fn control_parts(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut parts: Vec<_> = parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .filter(|p| {
            p.name.ends_with(".vml")
                || String::from_utf8_lossy(&p.content).contains("<formControlPr")
        })
        .map(|p| p.content)
        .collect();
    parts.sort();
    parts
}

#[test]
fn libreoffice_checkbox_position_font_and_alignment_survive_native_saves() {
    for source in [LO_CHECKBOX, LO_FONT, LO_ALIGN] {
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
        book.edit(&[(0, 30, 12, "Edited locally")], LIMIT).unwrap();
        // A saved native document must own the resources even without the
        // original ZIP, otherwise an unrelated edit can silently lose controls.
        book.source_package = None;
        let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let output = book.export_xlsx(LIMIT).unwrap();
        assert_eq!(control_parts(&output), control_parts(source));
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert_eq!(
            reopened.display(0, 30, 12, LIMIT).unwrap(),
            "Edited locally"
        );
        assert_eq!(
            reopened.sheets[0]
                .control_state
                .as_ref()
                .unwrap()
                .anchors
                .len(),
            book.sheets[0].control_state.as_ref().unwrap().anchors.len()
        );
    }
}

#[test]
fn controls_follow_axis_edits_without_changing_their_offsets() {
    let mut book = Spreadsheet::import_xlsx(LO_CHECKBOX, LIMIT).unwrap();
    let before = book.sheets[0]
        .control_state
        .as_ref()
        .unwrap()
        .anchors
        .clone();
    assert!(before.iter().any(|a| a.vml && a.cells == [3, 1, 6, 3]));
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    let after = &reopened.sheets[0].control_state.as_ref().unwrap().anchors;
    assert_eq!(after.len(), before.len());
    for (old, new) in before.iter().zip(after) {
        assert_eq!(
            new.cells,
            [
                old.cells[0] + 2,
                old.cells[1] + 1,
                old.cells[2] + 2,
                old.cells[3] + 1
            ]
        );
        for (a, b) in old.offsets.iter().zip(new.offsets) {
            assert!((a - b).abs() < 0.001, "Changed offset: {a} -> {b}");
        }
    }
}

#[test]
fn duplicated_sheet_controls_have_independent_exported_resources() {
    let mut book = Spreadsheet::import_xlsx(LO_FONT, LIMIT).unwrap();
    let mut copied = Spreadsheet::from_json(&book.to_json(), LIMIT)
        .unwrap()
        .sheets
        .remove(0);
    copied.name = "Copied controls".into();
    book.sheets.push(copied);
    book.source_package = None;
    book.edit_axis(1, false, 0, 2, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    for (first, second) in reopened.sheets[0]
        .control_state
        .as_ref()
        .unwrap()
        .anchors
        .iter()
        .zip(&reopened.sheets[1].control_state.as_ref().unwrap().anchors)
    {
        assert_eq!(first.cells[0] + 2, second.cells[0]);
        assert_eq!(first.cells[2] + 2, second.cells[2]);
    }
    book.delete_sheet(0, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    assert_eq!(reopened.sheets.len(), 1);
    assert_eq!(reopened.sheets[0].name, "Copied controls");
    assert!(reopened.sheets[0].controls.is_some());
}

#[test]
fn invalid_native_control_anchors_and_missing_resources_are_rejected() {
    let mut book = Spreadsheet::import_xlsx(LO_CHECKBOX, LIMIT).unwrap();
    book.sheets[0].control_state.as_mut().unwrap().anchors[0].cells[0] = 1_048_576;
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
    let mut book = Spreadsheet::import_xlsx(LO_CHECKBOX, LIMIT).unwrap();
    book.options.vml_drawings.clear();
    assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
}

#[test]
fn linked_control_formulas_follow_cells_and_worksheet_names() {
    let mut parts = parse_zip_archive(LO_CHECKBOX).unwrap();
    for part in &mut parts {
        if part.name.contains("ctrlProp") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace("lockText=\"1\"", "lockText=\"1\" fmlaLink=\"Sheet1!$B$2\"")
                .into_bytes();
        } else if part.name.ends_with(".vml") {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace(
                    "</x:ClientData>",
                    "<x:FmlaLink>Sheet1!$B$2</x:FmlaLink></x:ClientData>",
                )
                .into_bytes();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert_eq!(
        book.sheets[0]
            .control_state
            .as_ref()
            .unwrap()
            .formulas
            .len(),
        2
    );
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    book.rename_sheet(0, "Renamed sheet", LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for formula in &reopened.sheets[0].control_state.as_ref().unwrap().formulas {
        assert_eq!(formula.formula, "'Renamed sheet'!$C$3");
    }
    book.edit_axis(0, false, 2, -1, LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for formula in &reopened.sheets[0].control_state.as_ref().unwrap().formulas {
        assert!(formula.formula.contains("#REF!"), "{}", formula.formula);
    }
}

#[test]
fn adding_and_removing_notes_preserves_the_shared_control_drawing() {
    use safe_bash_rust::commands::spreadsheet::{Comment, TextRun};
    let mut book = Spreadsheet::import_xlsx(LO_CHECKBOX, LIMIT).unwrap();
    book.sheets[0].comments.push(Comment {
        row: 12,
        column: 5,
        author: "Ada".into(),
        runs: vec![TextRun {
            text: "Keep the checkbox".into(),
            attributes: Default::default(),
        }],
        vml: None,
    });
    book.source_package = None;
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let mut reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert_eq!(reopened.sheets[0].comments.len(), 1);
    assert_eq!(
        reopened.sheets[0].comments[0].runs[0].text,
        "Keep the checkbox"
    );
    assert!(reopened.sheets[0].comments[0].vml.is_some());
    reopened.sheets[0].comments.clear();
    let bytes = reopened.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&bytes).unwrap();
    let vml = String::from_utf8_lossy(
        &parts
            .iter()
            .find(|p| p.name.ends_with(".vml"))
            .unwrap()
            .content,
    );
    assert!(vml.contains("ObjectType=\"Checkbox\""));
    assert!(!vml.contains("ObjectType=\"Note\""));
    let reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert!(reopened.sheets[0].comments.is_empty());
}
