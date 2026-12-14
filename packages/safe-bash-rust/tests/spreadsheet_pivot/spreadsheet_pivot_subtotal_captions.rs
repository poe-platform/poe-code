use mcp_protocol_rust::json::{self, Value as Json};
use safe_bash_rust::commands::spreadsheet::{PivotCaptions, Spreadsheet};
const LIMIT: usize = 128 * 1024 * 1024;
fn parse(source: &str) -> Json {
    json::parse(source.as_bytes(), json::Limits::default()).unwrap()
}
fn fixture() -> Spreadsheet {
    Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/closedxml-pivot-subtotals.xlsx"),
        LIMIT,
    )
    .unwrap()
}
#[test]
fn closedxml_pivot_field_options_subtotal_caption_survives_json_and_excel() {
    // Port of ClosedXML 057f5976 XLPivotTableTests.PivotFieldOptionsSaveTest:
    // SetSubtotalCaption("Test caption") survives saving and reopening.
    let mut book = fixture();
    let (id, mut pivot) = book
        .options
        .pivots
        .iter()
        .next()
        .map(|(id, p)| (id.clone(), p.clone()))
        .unwrap();
    let field = pivot.rows[0];
    let captions = parse(&format!(
        r#"{{"fields":[],"subtotals":[[{field},"Test caption"]]}}"#
    ));
    pivot.captions = PivotCaptions::from_json(&captions).unwrap();
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            saved.options.pivots[&id]
                .captions
                .to_json()
                .get("subtotals"),
            captions.get("subtotals")
        );
        assert!(
            (0..30)
                .any(|r| (0..10).any(|c| saved.display(1, r, c, LIMIT).unwrap() == "Test caption"))
        );
    }
}

use safe_bash_rust::commands::spreadsheet::{PivotDataAxis, PivotSubtotal, PivotTable, PivotValue};
fn setup() -> (Spreadsheet, PivotTable) {
    let mut book = Spreadsheet::new();
    book.add_sheet("Report").unwrap();
    let source = "Region\tItem\tAmount\nEast\tApple\t10\nEast\tPear\t30\nWest\tApple\t20";
    let edits: Vec<_> = source
        .lines()
        .enumerate()
        .flat_map(|(r, line)| {
            line.split('\t')
                .enumerate()
                .map(move |(c, text)| (0, r, c, text))
        })
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    let pivot = PivotTable {
        calculated_items: Vec::new(),
        calculated_fields: Vec::new(),
        groupings: Vec::new(),
        name: "Sales".into(),
        sheet: 1,
        row: 0,
        column: 0,
        source_sheet: 0,
        source: [0, 0, 3, 2],
        source_binding: None,
        rows: vec![0, 1],
        columns: vec![],
        values: vec![PivotValue {
            field: 2,
            aggregate: "sum".into(),
            name: "Sales".into(),
            calculation: None,
        }],
        captions: Default::default(),
        collapsed: vec![],
        layout: None,
        data_axis: None,
        filters: vec![],
        subtotals: vec![PivotSubtotal {
            field: 0,
            aggregates: vec!["automatic".into()],
            at_top: false,
        }],
        row_totals: true,
        column_totals: true,
    };
    (book, pivot)
}
fn labels(book: &Spreadsheet) -> Vec<String> {
    (0..20)
        .flat_map(|r| (0..15).map(move |c| book.display(1, r, c, LIMIT).unwrap()))
        .collect()
}
#[test]
fn subtotal_templates_use_excel_item_markers_on_either_axis_and_roundtrip_exactly() {
    // LibreOffice abf91474804c xipivot.cxx lcl_convertExcelSubtotalName and
    // dptabres.cxx lcl_parseSubtotalName: Excel '?' substitutes the item;
    // Excel backslashes are literal (Calc's escape syntax is different).
    for rows in [true, false] {
        let (mut book, mut pivot) = setup();
        if !rows {
            pivot.columns = std::mem::take(&mut pivot.rows);
        }
        let caption = "計 ? / ? & <all> \\? _x0041_\tline\nnext\r終";
        pivot.captions.subtotals = vec![(0, caption.into())];
        book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
        for saved in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(
                saved
                    .options
                    .pivots
                    .values()
                    .next()
                    .unwrap()
                    .captions
                    .subtotals,
                [(0, caption.into())]
            );
            let cells = labels(saved);
            assert!(
                cells.contains(&"計 East / East & <all> \\East _x0041_\tline\nnext\r終".into())
            );
            assert!(
                cells.contains(&"計 West / West & <all> \\West _x0041_\tline\nnext\r終".into())
            );
            assert!(cells.contains(&"40".into()));
            assert!(cells.contains(&"60".into()));
        }
    }
}
#[test]
fn subtotal_captions_preserve_custom_aggregates_with_values_at_every_axis_position() {
    for rows in [true, false] {
        for position in 0..=2 {
            let (mut book, mut pivot) = setup();
            if !rows {
                pivot.columns = std::mem::take(&mut pivot.rows);
            }
            pivot.values.push(PivotValue {
                field: 2,
                aggregate: "count".into(),
                name: "Orders".into(),
                calculation: None,
            });
            pivot.data_axis = Some(PivotDataAxis { rows, position });
            pivot.subtotals[0].aggregates = vec!["sum".into(), "countNums".into()];
            pivot.captions.subtotals = vec![(0, "? summary".into())];
            book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
            for saved in [
                &book,
                &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            ] {
                let cells = labels(saved);
                assert!(
                    cells.contains(&"East summary".into()),
                    "rows={rows} position={position}"
                );
                assert!(cells.contains(&"40".into()));
                assert!(cells.contains(&"2".into()));
            }
        }
    }
}
#[test]
fn subtotal_captions_follow_source_fields_including_dormant_captions() {
    let (mut book, mut pivot) = setup();
    pivot.captions.subtotals = vec![(0, "? total".into()), (1, "Dormant".into())];
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    book.edit_axis(0, true, 1, 1, LIMIT).unwrap();
    assert_eq!(
        book.options.pivots["sales"].captions.subtotals,
        [(0, "? total".into()), (2, "Dormant".into())]
    );
    book.edit_axis(0, true, 2, -1, LIMIT).unwrap();
    assert_eq!(
        book.options.pivots["sales"].captions.subtotals,
        [(0, "? total".into())]
    );
}
#[test]
fn invalid_subtotal_captions_leave_the_workbook_unchanged() {
    let (mut book, mut pivot) = setup();
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    let before = book.to_json();
    for captions in [
        vec![(0, "a".into()), (0, "b".into())],
        vec![(3, "missing".into())],
        vec![(0, "bad\u{1}".into())],
        vec![(0, "x".repeat(32768))],
    ] {
        pivot.captions.subtotals = captions;
        assert!(book.set_pivot("sales", Some(pivot.clone()), LIMIT).is_err());
        assert_eq!(book.to_json(), before);
    }
    pivot.captions.subtotals = vec![(0, "x".repeat(2000))];
    assert!(book.set_pivot("sales", Some(pivot), 1000).is_err());
    assert_eq!(book.to_json(), before);
}
#[test]
fn old_caption_json_has_no_subtotal_override_and_explicit_empty_captions_are_preserved() {
    assert!(
        PivotCaptions::from_json(&parse(r#"{"fields":[]}"#))
            .unwrap()
            .subtotals
            .is_empty()
    );
    let (mut book, mut pivot) = setup();
    pivot.captions.subtotals = vec![(0, String::new())];
    book.set_pivot("sales", Some(pivot), LIMIT).unwrap();
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        saved
            .options
            .pivots
            .values()
            .next()
            .unwrap()
            .captions
            .subtotals,
        [(0, String::new())]
    );
    assert_eq!(saved.display(1, 3, 0, LIMIT).unwrap(), "");
    assert_eq!(saved.display(1, 3, 2, LIMIT).unwrap(), "40");
}

#[test]
fn explicit_ooxml_subtotal_caption_imports_and_exports_as_a_standard_attribute() {
    use safe_bash_rust::commands::codecs::{parse_zip_archive, serialize_zip_archive};
    let mut parts =
        parse_zip_archive(include_bytes!("../fixtures/closedxml-pivot-subtotals.xlsx")).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/pivotTables/pivotTable1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    assert!(xml.contains("<pivotField "));
    part.content = xml
        .replacen(
            "<pivotField ",
            r#"<pivotField subtotalCaption="Consolidated ? &amp; &lt;tax&gt;" "#,
            1,
        )
        .into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert_eq!(
        book.options
            .pivots
            .values()
            .next()
            .unwrap()
            .captions
            .subtotals,
        [(0, "Consolidated ? & <tax>".into())]
    );
    assert!(
        labels(&book)
            .iter()
            .any(|s| s.starts_with("Consolidated ") && s.ends_with(" & <tax>"))
    );
    let parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    let part = parts
        .iter()
        .find(|p| p.name == "xl/pivotTables/pivotTable1.xml")
        .unwrap();
    assert!(
        std::str::from_utf8(&part.content)
            .unwrap()
            .contains(r#"subtotalCaption="Consolidated ? &amp; &lt;tax&gt;""#)
    );
}

#[test]
fn repeated_item_markers_cannot_expand_beyond_the_calculation_budget() {
    let (mut book, mut pivot) = setup();
    let item = "界".repeat(1000);
    book.edit(&[(0, 1, 0, item.as_str()), (0, 2, 0, item.as_str())], LIMIT)
        .unwrap();
    book.set_pivot("sales", Some(pivot.clone()), LIMIT).unwrap();
    let before = book.to_json();
    pivot.captions.subtotals = vec![(0, "?".repeat(32767))];
    assert!(book.set_pivot("sales", Some(pivot), 2_000_000).is_err());
    assert_eq!(book.to_json(), before);
    assert!(labels(&book).contains(&"40".into()));
}
