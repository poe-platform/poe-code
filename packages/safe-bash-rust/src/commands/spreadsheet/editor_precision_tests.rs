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
