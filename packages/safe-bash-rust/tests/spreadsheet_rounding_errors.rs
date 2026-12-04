use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn rounding_errors_follow_argument_order_for_each_array_element() {
    // Individually checked in Microsoft's workbook evaluator, 2026-12-04.
    let cases: &[(&str, &[&[&str]])] = &[
        (r#""bad",#N/A"#, &[&["#VALUE!"]]),
        (r#"#N/A,"bad""#, &[&["#N/A"]]),
        (r#""bad",1/0"#, &[&["#VALUE!"]]),
        (r#"1/0,"bad""#, &[&["#DIV/0!"]]),
        (r#""1E308",#N/A"#, &[&["#VALUE!"]]),
        ("#N/A,40000", &[&["#N/A"]]),
        (r#"{"bad",1},#N/A"#, &[&["#VALUE!", "#N/A"]]),
        (r#"{"bad",1},NA()"#, &[&["#VALUE!", "#N/A"]]),
        (r#"{"bad",1},{#N/A,#N/A}"#, &[&["#VALUE!", "#N/A"]]),
        (r#"#N/A,{0,"bad"}"#, &[&["#N/A", "#N/A"]]),
        (
            r#"{"bad";2},{#N/A,0}"#,
            &[&["#VALUE!", "#VALUE!"], &["#N/A", "2"]],
        ),
        (
            r#"{"bad",2},{0;#N/A}"#,
            &[&["#VALUE!", "2"], &["#VALUE!", "#N/A"]],
        ),
        (r#"{#N/A,1},{0,"bad"}"#, &[&["#N/A", "#VALUE!"]]),
        (r#"IF(TRUE,"bad",0),NA()"#, &[&["#VALUE!"]]),
    ];
    let mut book = Spreadsheet::new();
    let mut formulas = Vec::new();
    for name in ["ROUND", "ROUNDUP", "ROUNDDOWN", "TRUNC"] {
        for (arguments, expected) in cases {
            formulas.push((format!("={name}({arguments})"), *expected));
        }
    }
    book.edit(
        &formulas
            .iter()
            .enumerate()
            .map(|(r, (s, _))| (0, r * 3, 0, s.as_str()))
            .collect::<Vec<_>>(),
        LIMIT,
    )
    .unwrap();
    for cycle in 0..3 {
        let mut differences = Vec::new();
        for (index, (source, expected)) in formulas.iter().enumerate() {
            assert_eq!(book.input(0, index * 3, 0), *source);
            for (row, values) in expected.iter().enumerate() {
                for (column, text) in values.iter().enumerate() {
                    let expected = if text.starts_with('#') {
                        Value::Error((*text).into())
                    } else {
                        Value::Number(text.parse().unwrap())
                    };
                    let cell = book.cell(0, index * 3 + row, column);
                    let actual = cell.as_ref().and_then(|c| c.value.as_ref());
                    if actual != Some(&expected) {
                        differences.push(format!(
                            "{source} [{row},{column}]: {actual:?}, expected {expected:?}"
                        ));
                    }
                }
            }
        }
        assert!(
            differences.is_empty(),
            "cycle {cycle}:\n{}",
            differences.join("\n")
        );
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn rounding_reference_errors_follow_edits_without_losing_array_shape() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "bad"),
            (0, 1, 0, "2"),
            (0, 0, 1, "=NA()"),
            (0, 1, 1, "0"),
        ],
        LIMIT,
    )
    .unwrap();
    for (column, name) in ["ROUND", "ROUNDUP", "ROUNDDOWN", "TRUNC"]
        .iter()
        .enumerate()
    {
        book.edit(
            &[(0, 0, column + 3, &format!("={name}(A1:A2,B1:B2)"))],
            LIMIT,
        )
        .unwrap();
    }
    for column in 3..7 {
        assert_eq!(
            book.cell(0, 0, column).unwrap().value,
            Some(Value::Error("#VALUE!".into()))
        );
        assert_eq!(
            book.cell(0, 1, column).unwrap().value,
            Some(Value::Number(2.))
        );
    }
    book.edit(&[(0, 0, 0, "3")], LIMIT).unwrap();
    for column in 3..7 {
        assert_eq!(
            book.cell(0, 0, column).unwrap().value,
            Some(Value::Error("#N/A".into()))
        );
        assert_eq!(
            book.cell(0, 1, column).unwrap().value,
            Some(Value::Number(2.))
        );
    }
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 0, 1, "=ROUND(SEQUENCE(1000),NA())")], 1000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
