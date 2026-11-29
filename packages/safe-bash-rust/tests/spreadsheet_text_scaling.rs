use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;

#[test]
fn sales_in_millions_preserve_amounts_and_captions_when_saved() {
    let book = Spreadsheet::import_xlsx(include_bytes!("fixtures/text-scaling-sales.xlsx"), LIMIT)
        .unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    for (row, expected) in ["12.5", "12500000", "$12.5M", "12.5"].iter().enumerate() {
        let address = format!("B{}", row + 1);
        let start = xml.find(&format!("<c r=\"{address}\"")).unwrap();
        let cell = xml[start..].split("</c>").next().unwrap();
        assert!(
            cell.contains(&format!("<v>{expected}</v>")),
            "{address}: {cell}"
        );
        assert_eq!(reopened.display(1, row, 1, LIMIT).unwrap(), *expected);
    }
}

#[test]
fn excel_calculated_millions_text_survives_saving() {
    // Reduced from IronCalc's Excel-calculated TEXT workbook (MIT):
    // https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/TEXT/TEXT.xlsx
    let book = Spreadsheet::import_xlsx(include_bytes!("fixtures/excel-text-scaling.xlsx"), LIMIT)
        .unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    assert!(xml.contains("<v>123,457 Millions</v>"), "{xml}");
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(
        reopened.display(0, 9, 11, LIMIT).unwrap(),
        "123,457 Millions"
    );
}

#[test]
fn text_distinguishes_scaling_grouping_and_literal_commas() {
    let mut book = Spreadsheet::new();
    let mut failures = Vec::new();
    for (value, pattern, expected) in [
        (12500000., "0.0,,", "12.5"),
        (12500000., r#"$#,##0.0,,"M""#, "$12.5M"),
        (123456789012., r#"#,##,, "Millions""#, "123,457 Millions"),
        (12500., "0.0,", "12.5"),
        (12500000000., "0.0,,,", "12.5"),
        (12500000., "0,,.0", "12.5"),
        (123456789012., "#,##0,,.0", "123,456.8"),
        (12500000., "#,##0.0", "12,500,000.0"),
        (12500000., r#"0.0",,""#, "12500000.0,,"),
        (12500000., r"0.0\,\,", "12500000.0,,"),
        (12500000., r"0.0,,\,", "12.5,"),
        (12500000., r#"0.0,,",M""#, "12.5,M"),
        (-12500000., "0.0,,", "-12.5"),
        (-12500000., "0.0,,;(0.0,,)", "(12.5)"),
        (12500000., "[>=1000000]0.0,,;0.0", "12.5"),
        (125., "[>=1000000]0.0,,;0.0", "125.0"),
        (0., "0.0,,", "0.0"),
        (12550000., "0.0,,", "12.6"),
        (125., "0.0,%", "12.5%"),
    ] {
        let formula = format!("=TEXT({value},\"{}\")", pattern.replace('"', "\"\""));
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        let actual = book.display(0, 0, 0, LIMIT).unwrap();
        if actual != expected {
            failures.push(format!("{formula}: {actual:?} != {expected:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn displayed_millions_keep_the_underlying_amount() {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "12500000")], LIMIT).unwrap();
    book.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some("0.0,,".into());
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "12.5");
    assert_eq!(book.input(0, 0, 0), "12500000");
    let saved = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(reopened.display(0, 0, 0, LIMIT).unwrap(), "12.5");
    assert_eq!(reopened.input(0, 0, 0), "12500000");
}
