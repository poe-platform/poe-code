use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;
const FIXTURES: [&[u8]; 7] = [
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox01.xlsx"),
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox02.xlsx"),
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox03.xlsx"),
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox04.xlsx"),
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox05.xlsx"),
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox06.xlsx"),
    include_bytes!("../fixtures/xlsxwriter-checkboxes/checkbox07.xlsx"),
];

fn positions(case: usize) -> Vec<(usize, usize, usize)> {
    match case {
        0 | 3 | 4 => vec![(0, 8, 4)],
        1 => vec![(0, 0, 0), (0, 2, 2), (0, 8, 4), (0, 9, 4)],
        2 => vec![(0, 0, 0), (0, 2, 2), (0, 8, 4), (0, 9, 4), (1, 0, 0)],
        _ => (1..=4).map(|row| (0, row, 1)).collect(),
    }
}

fn changed(mut change: impl FnMut(&str, String) -> String) -> Vec<u8> {
    let mut parts = parse_zip_archive(FIXTURES[0]).unwrap();
    for part in &mut parts {
        if let Ok(source) = String::from_utf8(part.content.clone()) {
            part.content = change(&part.name, source).into_bytes();
        }
    }
    serialize_zip_archive(&parts)
}
#[test]
fn reordered_property_bags_and_nonzero_style_mapping_indices_are_resolved() {
    let input = changed(|name, source| {
        if name.ends_with("featurePropertyBag.xml") {
            source
                .replace(
                    "<bag type=\"Checkbox\"/>",
                    "<bag type=\"Unused\"/><bag type=\"Checkbox\"/>",
                )
                .replace(
                    "<bagId k=\"CellControl\">0</bagId>",
                    "<bagId k=\"CellControl\">1</bagId>",
                )
                .replace(
                    "<bagId k=\"XFControls\">1</bagId>",
                    "<bagId k=\"XFControls\">2</bagId>",
                )
                .replace("<bagId>2</bagId>", "<bagId>0</bagId><bagId>3</bagId>")
        } else if name == "xl/styles.xml" {
            source.replace("xfComplement i=\"0\"", "xfComplement i=\"1\"")
        } else {
            source
        }
    });
    check(&Spreadsheet::import_xlsx(&input, LIMIT).unwrap(), 0);
}
#[test]
fn invalid_references_reject_import_instead_of_silently_dropping_controls() {
    for reference in ["-1", "99999999999999999999999999999999", "4"] {
        let input = changed(|name, source| {
            if name == "xl/styles.xml" {
                source.replace(
                    "xfComplement i=\"0\"",
                    &format!("xfComplement i=\"{reference}\""),
                )
            } else {
                source
            }
        });
        assert!(
            Spreadsheet::import_xlsx(&input, LIMIT).is_err(),
            "accepted {reference}"
        );
    }
    let input = changed(|name, source| {
        if name.ends_with("featurePropertyBag.xml") {
            source.replace(
                "<bagId k=\"CellControl\">0</bagId>",
                "<bagId k=\"CellControl\">999</bagId>",
            )
        } else {
            source
        }
    });
    assert!(Spreadsheet::import_xlsx(&input, LIMIT).is_err());
}
#[test]
fn differential_checkboxes_survive_conditional_format_export() {
    let input = changed(|name, source| {
        match name{
        "xl/styles.xml"=>source.replace("<dxfs count=\"0\"/>",r#"<dxfs count="1"><dxf><extLst><ext uri="{0417FA29-78FA-4A13-93AC-8FF0FAFDF519}" xmlns:xfpb="http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag"><xfpb:DXFComplement i="0"/></ext></extLst></dxf></dxfs>"#),
        "xl/featurePropertyBag/featurePropertyBag.xml"=>source.replace("</FeaturePropertyBags>",r#"<bag type="DXFComplements" extRef="DXFComplementsMapperExtRef"><a k="MappedFeaturePropertyBags"><bagId>2</bagId></a></bag></FeaturePropertyBags>"#),
        "xl/worksheets/sheet1.xml"=>source.replace("</sheetData>",r#"</sheetData><conditionalFormatting sqref="E9"><cfRule type="expression" dxfId="0" priority="1"><formula>TRUE</formula></cfRule></conditionalFormatting>"#),
        _=>source,
    }
    });
    let mut book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert!(
        book.options.conditional_formats[0]
            .style
            .attributes
            .iter()
            .any(|(k, v)| *k == "Checkbox" && v == "1")
    );
    book.edit(&[(0, 8, 4, "TRUE")], LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert!(
        reopened.options.conditional_formats[0]
            .style
            .attributes
            .iter()
            .any(|(k, v)| *k == "Checkbox" && v == "1")
    );
}
fn check(book: &Spreadsheet, case: usize) {
    for (sheet, row, column) in positions(case) {
        let style = book.cell_style(sheet, row, column).expect("checkbox style");
        assert!(
            style
                .attributes
                .iter()
                .any(|(k, v)| *k == "Checkbox" && v == "1"),
            "checkbox0{} sheet {sheet}, row {row}, column {column}: {:?}",
            case + 1,
            style.attributes
        );
    }
}
#[test]
fn xlsxwriter_excel_checkboxes_keep_native_styles_after_edit_and_roundtrip() {
    // XlsxWriter's comparison fixtures were authored by Microsoft Excel. Cases
    // cover mixed values, multiple sheets, fills, conditional formats and tables.
    for (case, input) in FIXTURES.into_iter().enumerate() {
        let mut book = Spreadsheet::import_xlsx(input, LIMIT).unwrap();
        check(&book, case);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), input);
        book.edit(&[(0, 20, 10, "unrelated")], LIMIT).unwrap();
        let saved = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        check(&saved, case);
        let output = saved.export_xlsx(LIMIT).unwrap();
        let parts = parse_zip_archive(&output).unwrap();
        assert!(
            parts.iter().any(|p| p.name.contains("featurePropertyBag")),
            "missing native checkbox definitions"
        );
        check(&Spreadsheet::import_xlsx(&output, LIMIT).unwrap(), case);
    }
}

#[test]
fn property_relationship_location_is_resolved_and_missing_parts_are_rejected() {
    let mut parts = parse_zip_archive(FIXTURES[0]).unwrap();
    for part in &mut parts {
        if part.name == "xl/_rels/workbook.xml.rels" {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace(
                    "featurePropertyBag/featurePropertyBag.xml",
                    "controls/native.xml",
                )
                .into_bytes();
        } else if part.name == "xl/featurePropertyBag/featurePropertyBag.xml" {
            part.name = "xl/controls/native.xml".into();
        }
    }
    check(
        &Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap(),
        0,
    );
    parts.retain(|part| part.name != "xl/controls/native.xml");
    assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
}
#[test]
fn duplicate_control_links_and_style_references_are_rejected() {
    for (part, needle) in [
        (
            "xl/featurePropertyBag/featurePropertyBag.xml",
            r#"<bagId k="CellControl">0</bagId>"#,
        ),
        ("xl/styles.xml", r#"<xfpb:xfComplement i="0"/>"#),
    ] {
        let input = changed(|name, source| {
            if name == part {
                source.replace(needle, &needle.repeat(2))
            } else {
                source
            }
        });
        assert!(
            Spreadsheet::import_xlsx(&input, LIMIT).is_err(),
            "accepted duplicate in {part}"
        );
    }
}
