use safe_bash_rust::commands::spreadsheet::{
    ConditionalFormat, ConditionalRule, Spreadsheet, Style,
};
use std::sync::Arc;

const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn delimited_exports_preserve_values_and_quote_utf8_fields() {
    let mut book = Spreadsheet::new();
    book.add_sheet("Export").unwrap();
    book.edit(
        &[
            (0, 0, 0, "Other sheet"),
            (1, 0, 0, "Name"),
            (1, 0, 1, "Value"),
            (1, 1, 0, "東京 🦀"),
            (1, 1, 1, "=2+3"),
            (1, 2, 0, "Comma, quote\""),
            (1, 2, 1, "line\nnext\rline"),
            (1, 3, 0, "tab\there"),
            (1, 3, 1, "=1/0"),
            (1, 4, 0, "'=literal"),
            (1, 4, 1, "'0012"),
        ],
        LIMIT,
    )
    .unwrap();
    let before = book.to_json();
    assert_eq!(book.export_csv(1, ',', LIMIT).unwrap(),
        "Name,Value\n東京 🦀,5\n\"Comma, quote\"\"\",\"line\nnext\rline\"\ntab\there,#DIV/0!\n=literal,0012\n".as_bytes());
    assert_eq!(book.export_csv(1, '\t', LIMIT).unwrap(),
        "Name\tValue\n東京 🦀\t5\n\"Comma, quote\"\"\"\t\"line\nnext\rline\"\n\"tab\there\"\t#DIV/0!\n=literal\t0012\n".as_bytes());
    assert_eq!(book.to_json(), before);
}

#[test]
fn delimited_exports_keep_number_formats_and_spilled_values() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "0.25"),
            (0, 0, 1, "2026-12-02"),
            (0, 0, 2, "1234.5"),
            (0, 1, 1, "=SEQUENCE(2,3)"),
        ],
        LIMIT,
    )
    .unwrap();
    for (column, format) in [(0, "0.0%"), (1, "yyyy-mm-dd"), (2, "#,##0.00")] {
        book.sheets[0].cells.get_mut(&(0, column)).unwrap().format = Some(format.into());
    }
    // Formatting far from data must not expand the exported rectangle.
    let mut blank = book.sheets[0].cells[&(0, 0)].clone();
    blank.value = None;
    blank.format = None;
    blank.style = Some(Arc::new(Style::default()));
    book.sheets[0].cells.insert((1_048_575, 16_383), blank);
    book.sheets[0].rows.entry(1).or_default().hidden = true;
    book.sheets[0].columns.entry(1).or_default().hidden = true;
    assert_eq!(
        book.export_csv(0, ',', LIMIT).unwrap(),
        b"25.0%,2026-12-02,\"1,234.50\",\n,1,2,3\n,4,5,6\n"
    );
    let reopened = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(
        reopened.export_csv(0, ',', LIMIT).unwrap(),
        book.export_csv(0, ',', LIMIT).unwrap()
    );
    book.set_conditional_formats(
        vec![ConditionalFormat {
            sheet: 0,
            ranges: vec![[2, 1, 2, 1]],
            priority: 1,
            stop_if_true: false,
            rule: ConditionalRule::Formula("TRUE".into()),
            style: Style::default(),
            format: Some("0.0%".into()),
        }],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        book.export_csv(0, ',', LIMIT).unwrap(),
        b"25.0%,2026-12-02,\"1,234.50\",\n,1,2,3\n,400.0%,5,6\n"
    );
}

#[test]
fn delimited_exports_include_live_pivot_results_without_rewriting_excel() {
    let bytes = include_bytes!("../fixtures/formulon-pivot-position/p_abs1.xlsx");
    let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    let before = book.to_json();
    let csv = String::from_utf8(book.export_csv(0, ',', LIMIT).unwrap()).unwrap();
    assert_eq!(
        csv,
        ",,\n,,\n行ラベル,Sum of Amt,Sum of Qty\nEast,220,10\nNorth,300,10\nWest,260,10\nCX,440,20\n総計,1220,50\n"
    );
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    book.edit(&[(1, 1, 3, "110")], LIMIT).unwrap();
    let csv = String::from_utf8(book.export_csv(0, ',', LIMIT).unwrap()).unwrap();
    assert!(csv.contains("CX,640,20\n総計,1520,50\n"));
}

#[test]
fn delimited_limits_and_invalid_requests_leave_the_workbook_unchanged() {
    let mut book = Spreadsheet::new();
    assert_eq!(book.export_csv(0, ',', 1).unwrap(), b"\n");
    assert!(book.export_csv(0, ',', 0).is_err());
    assert!(book.export_csv(1, ',', LIMIT).is_err());
    assert!(book.export_csv(0, ';', LIMIT).is_err());
    book.edit(&[(0, 0, 0, "\"東京\"")], LIMIT).unwrap();
    let before = book.to_json();
    let output = book.export_csv(0, ',', LIMIT).unwrap();
    assert_eq!(book.export_csv(0, ',', output.len()).unwrap(), output);
    assert!(book.export_csv(0, ',', output.len() - 1).is_err());
    assert_eq!(book.to_json(), before);
    book.edit(&[(0, 1_048_575, 16_383, "Last")], LIMIT).unwrap();
    let before = book.to_json();
    assert!(book.export_csv(0, ',', LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}
