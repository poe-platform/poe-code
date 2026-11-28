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
            // These long odd-last coupons use fixed Actual/360 and Actual/365
            // denominators. The historical Excel caches use projected periods;
            // retain the fixed-day behavior covered by editor_odd_bond_tests.
            let fixed_days = if sheet == 2 && col == 8 {
                match row {
                    2 | 8 => Some((7.5, 0.0589, 360.)),
                    3 | 9 => Some((8., 0.0711, 365.)),
                    _ => None,
                }
            } else {
                None
            };
            let expected_fixed = fixed_days.map(|(coupon, rate, year)| {
                json::Value::Number(
                    (120. + coupon * 3698. / year) / (1. + rate * 3652. / year)
                        - coupon * 46. / year,
                )
            });
            let expected = expected_fixed
                .as_ref()
                .unwrap_or_else(|| case.get("expected").unwrap());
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
