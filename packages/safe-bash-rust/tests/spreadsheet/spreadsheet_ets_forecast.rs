// Public Microsoft example workbook. The reference values are its original
// formula caches, independent of this engine. See excel-ets-forecast.tsv.
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn original_excel_ets_forecasts_intervals_and_statistics_survive_reopening() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/Forecast_ets_example.xlsx"), LIMIT)
            .unwrap();
    let cases: Vec<_> = include_str!("../fixtures/excel-ets-forecast.tsv")
        .lines()
        .filter(|s| !s.starts_with('#'))
        .map(|s| s.split('\t').collect::<Vec<_>>())
        .collect();
    assert_eq!(cases.len(), 77);
    for stage in 0..3 {
        let mut failures = Vec::new();
        for case in &cases {
            let address = case[0];
            let column = usize::from(address.as_bytes()[0] - b'A');
            let row = address[1..].parse::<usize>().unwrap() - 1;
            let actual = book.cell(0, row, column).and_then(|c| c.value.clone());
            let expected = case[2].parse::<f64>().unwrap();
            if !matches!(actual, Some(Value::Number(n)) if (n-expected).abs() <= expected.abs()*4e-12)
            {
                failures.push(format!("{address}: {actual:?}, expected {expected}"));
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
