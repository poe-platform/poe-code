use super::Spreadsheet;
use crate::commands::structured::{read_office_archive, xml};

const LIMIT: usize = 50_000_000;

#[test]
fn precision_as_displayed_invoice_survives_save_and_json() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../../../tests/fixtures/precision-as-displayed.xlsx"),
        LIMIT,
    )
    .unwrap();
    for _ in 0..2 {
        let saved = book.export_xlsx(LIMIT).unwrap();
        let parts = read_office_archive(&saved);
        let document = xml::parse(
            std::str::from_utf8(&parts["xl/workbook.xml"]).unwrap(),
            None,
            None,
        )
        .unwrap();
        let calc = super::xml_elements(&document.nodes, "calcPr");
        assert_eq!(super::xml_attribute(calc[0], "fullPrecision"), Some("0"));
        let sheet = xml::parse(
            std::str::from_utf8(&parts["xl/worksheets/sheet1.xml"]).unwrap(),
            None,
            None,
        )
        .unwrap();
        for (reference, expected) in [("B3", 0.33), ("B5", 3300.)] {
            let cells = super::xml_elements(&sheet.nodes, "c");
            let cell = cells
                .iter()
                .find(|c| super::xml_attribute(c, "r") == Some(reference))
                .unwrap();
            let values = super::xml_elements(&cell.children, "v");
            assert_eq!(super::xml_text(values[0]).parse::<f64>().unwrap(), expected);
        }
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(book.display(0, 2, 1, LIMIT).unwrap(), "0.33");
        assert_eq!(book.display(0, 4, 1, LIMIT).unwrap(), "3300.00");
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    }
    book.edit(&[(0, 3, 1, "20000")], LIMIT).unwrap();
    assert_eq!(book.display(0, 4, 1, LIMIT).unwrap(), "6600.00");
}

#[test]
fn precision_as_displayed_rounds_numeric_inputs_before_dependents() {
    for (format, input, expected) in [
        ("0.00", "0.3333333333333333", 0.33),
        ("0.00%", "0.3333333333333333", 0.3333),
        (r##""USD "#,##0.00;[Red](0.00)"##, "-1.235", -1.24),
        ("0.0,", "12345", 12300.),
        ("0.00E+00", "12345", 12300.),
        ("General", "0.3333333333333333", 1. / 3.),
        (r#"0.00"0%""#, "0.3333333333333333", 0.33),
        ("[>=1]0.0;0.000", "0.12345", 0.123),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
        book.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some(format.into());
        book.options.precision_as_displayed = true;
        book.edit(&[(0, 0, 1, "=A1*10000")], LIMIT).unwrap();
        assert!(
            matches!(book.sheets[0].cells[&(0, 0)].value, Some(super::model::Value::Number(n)) if n == expected),
            "{format}"
        );
        assert!(
            matches!(book.sheets[0].cells[&(0, 1)].value, Some(super::model::Value::Number(n)) if n == expected * 10000.),
            "{format}"
        );
    }
}

#[test]
fn precision_as_displayed_disabled_keeps_full_precision() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../../../tests/fixtures/precision-as-displayed.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.options.precision_as_displayed = false;
    book.edit(&[(0, 3, 1, "10000")], LIMIT).unwrap();
    assert_eq!(book.display(0, 4, 1, LIMIT).unwrap(), "3333.33");
}

#[test]
fn excel_formula_literals_truncate_decimal_tokens_before_binary_conversion() {
    // Microsoft Excel Online PartialWorkbook.evalFormula, 2026-12-03.
    // These are exact numeric results, not formatted/display-rounded strings.
    let cases = [
        ("=1234567890123456", 1234567890123450.),
        ("=0001234567890123456", 1234567890123450.),
        ("=-1234567890123456", -1234567890123450.),
        ("=1234567890123456%", 12345678901234.5),
        ("=0.1234567890123456", 0.123456789012345),
        ("=000.001234567890123456", 0.00123456789012345),
        ("=0.0000000000000001234567890123456", 1.23456789012345e-16),
        ("=9.999999999999999", 9.99999999999999),
        ("=0.99999999999999999", 0.999999999999999),
        ("=1234567890123456E-30", 1.23456789012345e-15),
        ("=1.234567890123456E20", 1.23456789012345e20),
        ("=123456789012345.99", 123456789012345.),
        ("=1000000000000000.99", 1000000000000000.),
        ("=1.2345678901234509", 1.23456789012345),
        ("=0.3333333333333333", 0.333333333333333),
        ("=1/3", 1. / 3.),
        ("=2.2250738585072014E-308", 0.),
        ("=1e-308", 0.),
        ("=34*(1+10/100)", 37.400000000000006),
        ("=LET(x,1234567890123456,x)", 1234567890123450.),
        (
            "=SUM({1234567890123456,0.1234567890123456})",
            1234567890123450.,
        ),
    ];
    let mut book = Spreadsheet::new();
    book.edit(
        &cases
            .iter()
            .enumerate()
            .map(|(row, (source, _))| (0, row, 0, *source))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for cycle in 0..3 {
        for (row, (source, expected)) in cases.iter().enumerate() {
            assert_eq!(
                book.cell(0, row, 0).unwrap().value,
                Some(super::Value::Number(*expected)),
                "{source}, cycle {cycle}"
            );
            assert_eq!(
                book.input(0, row, 0),
                *source,
                "authored token, cycle {cycle}"
            );
        }
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn numeric_cells_and_calculated_results_keep_full_precision() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1234567890123456"),
            (0, 0, 1, "=A1"),
            (0, 1, 0, "=1/3"),
            (0, 1, 1, "=A2"),
        ],
        LIMIT,
    )
    .unwrap();
    book.set_named_expression(
        None,
        super::NamedExpression {
            name: "LongLiteral".into(),
            expression: "msoxl:=1234567890123456".into(),
            sheet: None,
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    book.edit(&[(0, 2, 0, "=LongLiteral")], LIMIT).unwrap();
    for cycle in 0..3 {
        for column in 0..2 {
            assert_eq!(
                book.cell(0, 0, column).unwrap().value,
                Some(super::Value::Number(1234567890123456.))
            );
            assert_eq!(
                book.cell(0, 1, column).unwrap().value,
                Some(super::Value::Number(1. / 3.))
            );
        }
        assert_eq!(
            book.cell(0, 2, 0).unwrap().value,
            Some(super::Value::Number(1234567890123450.))
        );
        let source = &book.options.names[0].expression;
        assert_eq!(
            source.strip_prefix("msoxl:=").unwrap_or(source),
            "1234567890123456"
        );
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}
