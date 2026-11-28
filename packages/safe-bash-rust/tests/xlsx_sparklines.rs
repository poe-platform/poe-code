use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;

#[test]
fn renaming_sparkline_source_preserves_trend_and_anchor() {
    for name in ["Settled", "Owner's & settled"] {
        let mut book = Spreadsheet::import_xlsx(
            include_bytes!("fixtures/weekly-receipts-sparkline.xlsx"),
            LIMIT,
        )
        .unwrap();
        let values: Vec<_> = (1..=12)
            .map(|c| book.display(1, 0, c, LIMIT).unwrap())
            .collect();
        book.rename_sheet(1, name, LIMIT).unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        let xml = reopened.sheets[0].sparkline_extensions.as_ref().unwrap();
        let expected = if name == "Settled" {
            "Settled!B1:M1"
        } else {
            "'Owner''s &amp; settled'!B1:M1"
        };
        assert!(xml.contains(expected), "{xml}");
        assert!(!xml.contains("Receipts!"), "{xml}");
        assert!(xml.contains(">A2</"), "{xml}");
        assert!(xml.contains("rgb=\"FFDB11BD\""), "{xml}");
        assert_eq!(
            values,
            (1..=12)
                .map(|c| reopened.display(1, 0, c, LIMIT).unwrap())
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn deleting_sparkline_source_marks_reference_missing() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/weekly-receipts-sparkline.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.delete_sheet(1, LIMIT).unwrap();
    let xml = book.sheets[0].sparkline_extensions.as_ref().unwrap();
    assert!(xml.contains("#REF!"), "{xml}");
    assert!(!xml.contains("Receipts!"), "{xml}");
    assert!(xml.contains(">A2</"), "{xml}");
}

#[test]
fn saving_report_preserves_sparkline_and_source_values() {
    // Reduced from LibreOffice sc/qa/unit/data/xlsx/Sparklines.xlsx.
    let input = include_bytes!("fixtures/libreoffice-sparkline.xlsx");
    let mut book = Spreadsheet::import_xlsx(input, LIMIT).unwrap();
    for _ in 0..2 {
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        let saved = book.export_xlsx(LIMIT).unwrap();
        let sheet = parse_zip_archive(&saved)
            .unwrap()
            .into_iter()
            .find(|part| part.name == "xl/worksheets/sheet1.xml")
            .unwrap();
        let xml = String::from_utf8(sheet.content).unwrap();
        assert!(xml.contains(":sparklineGroup "), "{xml}");
        assert!(xml.contains(">Sheet1!B1:M1</"), "{xml}");
        assert!(xml.contains(">A2</"), "{xml}");
        assert!(xml.contains("rgb=\"FFDB11BD\""), "{xml}");
        assert!(xml.contains("http://schemas.microsoft.com/office/excel/2006/main"));
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "4");
        assert_eq!(book.display(0, 0, 12, LIMIT).unwrap(), "1");
        book.edit(&[(0, 3, 0, "Report")], LIMIT).unwrap();
    }
}

#[test]
fn sparklines_share_the_extension_list_with_data_bars() {
    use safe_bash_rust::commands::spreadsheet::{
        ConditionalFormat, ConditionalRule, DataBar, Style,
    };
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("fixtures/libreoffice-sparkline.xlsx"), LIMIT)
            .unwrap();
    let rule = ConditionalFormat {
        sheet: 0,
        ranges: vec![[0, 1, 0, 12]],
        priority: 1,
        stop_if_true: false,
        rule: ConditionalRule::DataBar(DataBar {
            direction: "context".into(),
            axis: "automatic".into(),
            min: None,
            max: None,
            positive_color: "FF638EC6".into(),
            negative_color: Some("FFFF0000".into()),
            is_gradient: false,
            show_value: true,
            min_length: 0,
            max_length: 100,
            border_color: None,
            negative_border_color: None,
            axis_color: "FF000000".into(),
        }),
        style: Style::default(),
        format: None,
    };
    book.set_conditional_formats(vec![rule], LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let sheet = parse_zip_archive(&saved)
        .unwrap()
        .into_iter()
        .find(|part| part.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let xml = String::from_utf8(sheet.content).unwrap();
    assert_eq!(xml.matches("<extLst>").count(), 2); // One cell rule and one worksheet list.
    assert!(xml.contains(":sparklineGroup "), "{xml}");
    assert!(xml.contains("<x14:conditionalFormattings>"), "{xml}");
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    let before = book
        .conditional_styles(0, &[(0, 1), (0, 4)], LIMIT)
        .unwrap();
    let after = reopened
        .conditional_styles(0, &[(0, 1), (0, 4)], LIMIT)
        .unwrap();
    for position in [(0, 1), (0, 4)] {
        assert_eq!(
            after[&position].data_bar.as_ref().unwrap().value,
            before[&position].data_bar.as_ref().unwrap().value
        );
    }
}
