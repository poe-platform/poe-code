use mcp_protocol_rust::json::{self, Value as Json};
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;
fn text(value: &Json) -> String {
    let Json::String(s) = value else {
        panic!("{value:?}")
    };
    String::from_utf16(s).unwrap()
}
fn array(value: &Json) -> &[Json] {
    let Json::Array(a) = value else {
        panic!("{value:?}")
    };
    a
}
fn index(value: &Json) -> usize {
    let Json::Number(n) = value else {
        panic!("{value:?}")
    };
    *n as usize
}

#[test]
fn pivotby_matches_original_excel_caches_after_json_and_xlsx_reopening() {
    // Factual inputs and results from the public Ablebits example workbook.
    // The URL and original SHA-256 are recorded in the fixture. Expected values
    // must never be regenerated from this engine or from the ported algorithm.
    let fixture = json::parse(
        include_bytes!("../fixtures/excel-pivotby.json"),
        json::Limits::default(),
    )
    .unwrap();
    let cases = array(fixture.get("cases").unwrap());
    assert_eq!(cases.len(), 21);
    let mut failures = Vec::new();
    for case in cases {
        let before = failures.len();
        let mut book = Spreadsheet::new();
        let edits: Vec<_> = array(case.get("inputs").unwrap())
            .iter()
            .map(|input| {
                let row = array(input);
                let value = match &row[2] {
                    Json::String(_) => format!("'{}", text(&row[2])),
                    Json::Number(n) => n.to_string(),
                    Json::Bool(b) => if *b { "TRUE" } else { "FALSE" }.into(),
                    _ => panic!("Unexpected input"),
                };
                (index(&row[0]), index(&row[1]), value)
            })
            .collect();
        book.edit(
            &edits
                .iter()
                .map(|(r, c, v)| (0, *r, *c, v.as_str()))
                .collect::<Vec<_>>(),
            LIMIT,
        )
        .unwrap();
        let formula = text(case.get("formula").unwrap());
        book.edit(&[(0, 0, 30, &formula)], LIMIT).unwrap();
        let expected = array(case.get("expected").unwrap());
        for stage in 0..3 {
            for (r, row) in expected.iter().enumerate() {
                for (c, reference) in array(row).iter().enumerate() {
                    let cell = book.cell(0, r, 30 + c);
                    let actual = cell.as_ref().and_then(|cell| cell.value.as_ref());
                    let matches = match reference {
                        Json::Number(n) => {
                            matches!(actual,Some(Value::Number(a)) if (a-n).abs()<=n.abs().max(1.)*2e-12)
                        }
                        Json::String(_) => {
                            book.display(0, r, 30 + c, LIMIT).unwrap() == text(reference)
                        }
                        Json::Null => book.display(0, r, 30 + c, LIMIT).unwrap().is_empty(),
                        Json::Bool(b) => matches!(actual,Some(Value::Bool(a)) if a==b),
                        _ => panic!("Unexpected reference"),
                    };
                    if !matches {
                        failures.push(format!(
                            "{} {} stage {stage} ({r},{c}): {actual:?}, expected {reference:?}",
                            text(case.get("source_sheet").unwrap()),
                            formula
                        ));
                    }
                }
                if !book
                    .display(0, r, 30 + array(row).len(), LIMIT)
                    .unwrap()
                    .is_empty()
                {
                    failures.push(format!(
                        "{formula} stage {stage}: unexpected column at row {r}"
                    ));
                }
            }
            for c in 0..array(&expected[0]).len() {
                if !book
                    .display(0, expected.len(), 30 + c, LIMIT)
                    .unwrap()
                    .is_empty()
                {
                    failures.push(format!(
                        "{formula} stage {stage}: unexpected row at column {c}"
                    ));
                }
            }
            book = if stage == 0 {
                Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
            } else {
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
            };
        }
        if failures.len() > before {
            eprintln!(
                "{} mismatches; first: {}",
                failures.len() - before,
                failures[before]
            );
        }
    }
    assert!(
        failures.is_empty(),
        "{} mismatches:\n{}",
        failures.len(),
        failures.into_iter().take(24).collect::<Vec<_>>().join("\n")
    );
}

fn scalar_round_trips(formula: &str) -> Vec<Value<String>> {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
    let mut results = Vec::new();
    for stage in 0..3 {
        results.push(book.cell(0, 0, 0).unwrap().value.clone().unwrap());
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    results
}

#[test]
fn percentage_denominators_follow_both_parent_axes_and_custom_lambdas() {
    // The first A/1,X/1 intersection contains 1. Its column, row, grand,
    // parent-column and parent-row source totals are 16, 3, 36, 3 and 4.
    let rows = r#"{"A",1;"A",1;"A",2;"A",2;"B",1;"B",1;"B",2;"B",2}"#;
    let columns = r#"{"X",1;"X",2;"X",1;"Y",1;"X",1;"X",2;"X",1;"Y",1}"#;
    for callback in ["PERCENTOF", "LAMBDA(part,whole,SUM(part)/SUM(whole))"] {
        for (relative, denominator) in [16., 3., 36., 3., 4.].into_iter().enumerate() {
            let formula = format!(
                "=LET(f,{callback},INDEX(PIVOTBY({rows},{columns},SEQUENCE(8),f,0,0,,0,,,{relative}),3,3))"
            );
            for actual in scalar_round_trips(&formula) {
                assert!(
                    matches!(actual,Value::Number(n) if (n-1./denominator).abs()<1e-12),
                    "{formula}: {actual:?}"
                );
            }
        }
    }
}

#[test]
fn callback_vectors_and_totals_before_data_keep_their_shape() {
    for actual in scalar_round_trips(
        r#"=INDEX(PIVOTBY({"A";"A";"B"},{"X";"X";"X"},{1;2;100},HSTACK(SUM,COUNT),0,0,-3),3,1)"#,
    ) {
        assert_eq!(
            actual,
            Value::Text("A".into()),
            "sort by the second aggregation, COUNT"
        );
    }
    for (callback, options, expected) in [
        (
            "VSTACK(SUM,COUNT)",
            "0,0,,0",
            r#"[[null,null,"X","Y"],["A","SUM",1,2],["A","COUNT",1,1],["B","SUM",3,4],["B","COUNT",1,1]]"#,
        ),
        (
            "HSTACK(SUM,COUNT)",
            "0,0,,0",
            r#"[[null,"X","X","Y","Y"],[null,"SUM","COUNT","SUM","COUNT"],["A",1,1,2,1],["B",3,1,4,1]]"#,
        ),
        (
            "SUM",
            "0,-1,,-1",
            r#"[[null,"Total","X","Y"],["Total",10,4,6],["A",3,1,2],["B",7,3,4]]"#,
        ),
    ] {
        let formula = format!(
            r#"=PIVOTBY({{"A";"A";"B";"B"}},{{"X";"Y";"X";"Y"}},{{1;2;3;4}},{callback},{options})"#
        );
        let expected = json::parse(expected.as_bytes(), json::Limits::default()).unwrap();
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        for stage in 0..3 {
            for (r, row) in array(&expected).iter().enumerate() {
                for (c, reference) in array(row).iter().enumerate() {
                    let expected = match reference {
                        Json::Number(n) => n.to_string(),
                        Json::String(_) => text(reference),
                        Json::Null => String::new(),
                        _ => panic!(),
                    };
                    assert_eq!(
                        book.display(0, r, c, LIMIT).unwrap(),
                        expected,
                        "{formula}, stage {stage}, {r},{c}"
                    );
                }
                assert_eq!(
                    book.display(0, r, array(row).len(), LIMIT).unwrap(),
                    "",
                    "unexpected output column"
                );
            }
            for c in 0..array(&array(&expected)[0]).len() {
                assert_eq!(
                    book.display(0, array(&expected).len(), c, LIMIT).unwrap(),
                    "",
                    "unexpected output row"
                );
            }
            book = if stage == 0 {
                Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
            } else {
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
            };
        }
    }
}

#[test]
fn invalid_shapes_callbacks_options_and_filter_errors_remain_typed() {
    for (formula, error) in [
        (r#"=PIVOTBY({"A";"B"},{"X"},{1;2},SUM)"#, "#VALUE!"),
        (
            r#"=PIVOTBY({"A";"B"},{"X";"Y"},{1,2;3,4},HSTACK(SUM,COUNT,AVERAGE),0)"#,
            "#VALUE!",
        ),
        (
            r#"=PIVOTBY({"A";"B"},{"X";"Y"},{1;2},VSTACK(HSTACK(SUM,COUNT),HSTACK(MAX,MIN)),0)"#,
            "#VALUE!",
        ),
        (r#"=PIVOTBY({"A"},{"X"},{1},SUM,0,0,,0,,,5)"#, "#VALUE!"),
        (
            r#"=PIVOTBY({"A";"B"},{"X";"Y"},{1;2},SUM,0,0,,0,,{TRUE;#N/A})"#,
            "#N/A",
        ),
    ] {
        for actual in scalar_round_trips(formula) {
            assert_eq!(actual, Value::Error(error.into()), "{formula}");
        }
    }
}

#[test]
fn edits_recalculate_spill_dependents_and_preserve_blocking_cells() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "A"),
            (0, 1, 0, "A"),
            (0, 2, 0, "B"),
            (0, 3, 0, "B"),
            (0, 0, 1, "X"),
            (0, 1, 1, "Y"),
            (0, 2, 1, "X"),
            (0, 3, 1, "Y"),
            (0, 0, 2, "1"),
            (0, 1, 2, "2"),
            (0, 2, 2, "3"),
            (0, 3, 2, "4"),
            (0, 0, 4, "=PIVOTBY(A1:A4,B1:B4,C1:C4,SUM,0,0,,0)"),
            (0, 0, 9, "=SUM(DROP(E1#,1))"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 0, 9, LIMIT).unwrap(), "10");
    book.edit(&[(0, 3, 2, "8")], LIMIT).unwrap();
    assert_eq!(book.display(0, 2, 6, LIMIT).unwrap(), "8");
    assert_eq!(book.display(0, 0, 9, LIMIT).unwrap(), "14");
    book.edit(&[(0, 3, 4, "occupied"), (0, 3, 0, "C")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.display(0, 3, 4, LIMIT).unwrap(), "occupied");
    book.edit(&[(0, 3, 4, "")], LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 6, LIMIT).unwrap(), "8");
    assert_eq!(book.display(0, 0, 9, LIMIT).unwrap(), "14");
    let before = book.to_json();
    assert!(
        book.edit(
            &[(
                0,
                0,
                12,
                "=PIVOTBY(SEQUENCE(3000),SEQUENCE(3000),SEQUENCE(3000),SUM,0,0,,0)"
            )],
            64 * 1024
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn original_excel_workbook_recalculates_source_formulas_and_grouped_spills() {
    // Match the application calculation budget for the complete, styled workbook.
    const LIMIT: usize = 1024 * 1024 * 1024;
    let fixture = json::parse(
        include_bytes!("../fixtures/excel-pivotby.json"),
        json::Limits::default(),
    )
    .unwrap();
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/excel-pivotby.xlsx"), LIMIT).unwrap();
    let mut compared = 0;
    for stage in 0..3 {
        for case in array(fixture.get("cases").unwrap()) {
            let path = text(case.get("source_sheet").unwrap());
            let sheet: usize = path
                .strip_prefix("xl/worksheets/sheet")
                .unwrap()
                .strip_suffix(".xml")
                .unwrap()
                .parse::<usize>()
                .unwrap()
                - 1;
            let address = text(case.get("cell").unwrap());
            let split = address.find(|c: char| c.is_ascii_digit()).unwrap();
            let column = address[..split]
                .bytes()
                .fold(0usize, |n, c| n * 26 + usize::from(c - b'A' + 1))
                - 1;
            let row = address[split..].parse::<usize>().unwrap() - 1;
            for (r, expected) in array(case.get("expected").unwrap()).iter().enumerate() {
                for (c, reference) in array(expected).iter().enumerate() {
                    let cell = book.cell(sheet, row + r, column + c);
                    let actual = cell.as_ref().and_then(|cell| cell.value.as_ref());
                    let valid = match reference {
                        Json::Number(n) => {
                            matches!(actual, Some(Value::Number(a)) if (a-n).abs() <= n.abs().max(1.)*2e-12)
                        }
                        Json::String(_) => {
                            book.display(sheet, row + r, column + c, LIMIT).unwrap()
                                == text(reference)
                        }
                        Json::Null => book
                            .display(sheet, row + r, column + c, LIMIT)
                            .unwrap()
                            .is_empty(),
                        Json::Bool(b) => matches!(actual,Some(Value::Bool(a)) if a==b),
                        _ => panic!("Unexpected reference"),
                    };
                    assert!(
                        valid,
                        "{path} {address}, stage {stage} ({r},{c}): {actual:?}, expected {reference:?}"
                    );
                    compared += 1;
                }
            }
        }
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    assert_eq!(compared, 4104);
}
