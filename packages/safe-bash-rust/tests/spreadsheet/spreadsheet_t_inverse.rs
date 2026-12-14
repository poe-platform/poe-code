// Complete unchanged IronCalc 4b72c356 Excel workbook and its 30 formula caches.
// MIT, LICENSE.IronCalc. The cache values are independent of our implementation.
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;
const INPUT: &[u8] = include_bytes!("../fixtures/T_INV_issue_1807.xlsx");

#[test]
fn original_excel_inverse_t_caches_survive_reopening() {
    let cases: Vec<_> = include_str!("../fixtures/t-inverse-excel.tsv")
        .lines()
        .filter(|line| !line.starts_with('#'))
        .map(|line| line.split('\t').collect::<Vec<_>>())
        .collect();
    assert_eq!(cases.len(), 30);
    let mut book = Spreadsheet::import_xlsx(INPUT, LIMIT).unwrap();
    for stage in 0..3 {
        let mut failures = Vec::new();
        for case in &cases {
            let row = case[0][1..].parse::<usize>().unwrap() - 1;
            let value = book.cell(0, row, 1).and_then(|c| c.value.clone());
            let valid = match (case[2], value.as_ref()) {
                ("n", Some(Value::Number(actual))) => {
                    let expected = case[3].parse::<f64>().unwrap();
                    (*actual - expected).abs() <= expected.abs() * 4e-13
                }
                ("e", Some(Value::Error(error))) => *error == case[3],
                _ => false,
            };
            if !valid {
                failures.push(format!(
                    "{} {}: {value:?}, expected {}",
                    case[0], case[1], case[3]
                ));
            }
        }
        assert!(
            failures.is_empty(),
            "stage {stage}:\n{}",
            failures.join("\n")
        );
        book = if stage == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
}

#[test]
fn inverse_t_endpoints_remain_typed_in_arrays_and_fallbacks() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=T.INV({0,0.5;1,-0.1},1.9)"),
            (0, 4, 0, "=TINV({0,1},TRUE)"),
            (0, 6, 0, "=IFERROR(T.INV(0,1),\"fallback\")"),
            (0, 7, 0, "=ERROR.TYPE(T.INV.2T(0,1))"),
            (0, 8, 0, "=T.INV(#N/A,1)"),
            (0, 9, 0, "=T.INV(0,#REF!)"),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, want) in [
        (0, 0, "#DIV/0!"),
        (0, 1, "0"),
        (1, 0, "#NUM!"),
        (1, 1, "#NUM!"),
        (4, 0, "#DIV/0!"),
        (4, 1, "0"),
        (6, 0, "fallback"),
        (7, 0, "2"),
        (8, 0, "#N/A"),
        (9, 0, "#REF!"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
    }
    book.edit(&[(0, 11, 0, "0"), (0, 11, 1, "=T.INV(A12,1)")], LIMIT)
        .unwrap();
    assert_eq!(book.display(0, 11, 1, LIMIT).unwrap(), "#DIV/0!");
    book.edit(&[(0, 11, 0, "0.5")], LIMIT).unwrap();
    assert_eq!(book.display(0, 11, 1, LIMIT).unwrap(), "0");
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 11, 0, "=T.INV(SEQUENCE(1000),1)")], 1000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
