use safe_bash_rust::commands::{
    codecs::parse_zip_archive,
    spreadsheet::{Spreadsheet, Value},
};

const LIMIT: usize = 50_000_000;

#[test]
fn excel_boolean_text_errors_survive_saving() {
    // Minimized from Apache POI's Excel-produced FormulaEvalTestData_Copy.xlsx:
    // https://github.com/apache/poi/blob/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/FormulaEvalTestData_Copy.xlsx
    let source = include_bytes!("fixtures/excel-numeric-boolean-text.xlsx");
    let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    for address in ["G756", "J276", "I1252"] {
        let start = xml.find(&format!("<c r=\"{address}\"")).unwrap();
        let cell = xml[start..].split("</c>").next().unwrap();
        assert!(cell.contains("t=\"e\""), "{address}: {cell}");
        assert!(cell.contains("<v>#VALUE!</v>"), "{address}: {cell}");
    }
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(reopened.input(0, 17, 1), "=\"TRUE\"");
    assert!(matches!(
        reopened.cell(0, 17, 1).unwrap().value.as_ref(),
        Some(Value::Text(text)) if text == "TRUE"
    ));
    for (row, column) in [(755, 6), (275, 9), (1251, 8)] {
        assert_eq!(reopened.display(0, row, column, LIMIT).unwrap(), "#VALUE!");
    }
}

#[test]
fn numeric_functions_distinguish_boolean_text_numbers_and_booleans() {
    let mut book = Spreadsheet::new();
    for name in ["INT", "COS", "SIN"] {
        for (source, expected) in [
            ("=\"TRUE\"", None),
            ("=\"FALSE\"", None),
            ("=\" tRuE \"", None),
            ("=\" false \"", None),
            ("=\"1\"", Some(1.0_f64)),
            ("=\"0\"", Some(0.0)),
            ("TRUE", Some(1.0)),
            ("FALSE", Some(0.0)),
        ] {
            for argument in ["A1", source.strip_prefix('=').unwrap_or(source)] {
                let formula = format!("={name}({argument})");
                book.edit(&[(0, 0, 0, source), (0, 0, 1, &formula)], LIMIT)
                    .unwrap();
                match expected {
                    None => assert_eq!(
                        book.display(0, 0, 1, LIMIT).unwrap(),
                        "#VALUE!",
                        "{formula}, A1={source}"
                    ),
                    Some(number) => {
                        let expected = match name {
                            "COS" => number.cos(),
                            "SIN" => number.sin(),
                            _ => number.floor(),
                        };
                        let Some(Value::Number(actual)) = book.cell(0, 0, 1).unwrap().value else {
                            panic!("{formula}, A1={source}: expected a number");
                        };
                        assert_eq!(actual, expected, "{formula}, A1={source}");
                    }
                }
            }
        }
    }
}
