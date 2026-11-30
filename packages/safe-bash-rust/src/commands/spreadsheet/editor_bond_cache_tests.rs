// Unmodified Excel fixtures from IronCalc f93662006b8fb1c401dc870bbda26c5d60ac6037
// (MIT, LICENSE.IronCalc). Cached values extracted verbatim; all formula cells included.
use super::{Spreadsheet, Value};
use mcp_protocol_rust::json;
#[test]
fn upstream_regular_and_odd_bond_excel_formula_caches() {
    const LIMIT: usize = 128 * 1024 * 1024;
    let json::Value::Array(cases) = json::parse(
        include_bytes!("fixtures/ironcalc-bond-caches.json"),
        json::Limits {
            max_bytes: 1_000_000,
            max_depth: 12,
            max_nodes: 10000,
        },
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(cases.len(), 352);
    let mut failures = Vec::new();
    let book =
        Spreadsheet::import_xlsx(include_bytes!("fixtures/ironcalc-price-yield.xlsx"), LIMIT)
            .unwrap();
    let restored = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for (stage, book) in [("import", book), ("JSON", restored), ("Excel", excel)] {
        for case in &cases {
            let text = |key| match case.get(key).unwrap() {
                json::Value::String(s) => String::from_utf16(s).unwrap(),
                _ => panic!(),
            };
            let index = |key| match case.get(key).unwrap() {
                json::Value::Number(n) => *n as usize,
                _ => panic!(),
            };
            let (sheet, row, col) = (index("sheet"), index("row"), index("column"));
            let cell = book.sheets[sheet].cells.get(&(row, col));
            let actual = cell.and_then(|c| c.value.as_ref());
            let expected = case.get("expected").unwrap();
            let matches = match (actual, expected) {
                (Some(Value::Number(a)), json::Value::Number(b)) => {
                    (*a - *b).abs() <= 1e-10 * b.abs().max(1.)
                }
                (Some(Value::Error(a)), json::Value::String(b)) if text("type") == "e" => {
                    a.encode_utf16().eq(b.iter().copied())
                }
                _ => false,
            };
            if !matches {
                failures.push(format!(
                    "{stage} sheet {sheet} {}: {} != {expected:?} ({})",
                    text("address"),
                    book.display(sheet, row, col, LIMIT).unwrap(),
                    book.input(sheet, row, col)
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
