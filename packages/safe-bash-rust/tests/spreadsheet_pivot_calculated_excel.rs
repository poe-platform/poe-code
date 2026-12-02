//! Port of Formulon e49de9e5 PivotCalcFixture.EngineDrawsTheGridExcelSaved
//! and the calc_items XLSB parity twins (Apache-2.0, LICENSE.Formulon).
//! The unmodified workbooks contain Excel's own expected report cells.
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{Spreadsheet, Value},
};
const LIMIT: usize = 128 * 1024 * 1024;
fn check(bytes: &[u8]) {
    let mut parts = parse_zip_archive(bytes).unwrap();
    // Disconnect the report from its pivot definition to read Excel's stored
    // worksheet values without recalculating the pivot through this engine.
    parts.retain(|part| !part.name.starts_with("xl/worksheets/_rels/"));
    let expected = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert!(expected.options.pivots.is_empty());
    let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    assert!(
        !book.options.pivots.is_empty(),
        "the report must be live, not a preserved cache"
    );
    let sheet = book.options.pivots.values().next().unwrap().sheet;
    book.edit(&[(1, 100, 12, "Unrelated edit")], LIMIT).unwrap();
    for book in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let mut differences = Vec::new();
        for row in 0..64 {
            for column in 0..16 {
                let want = expected
                    .cell(sheet, row, column)
                    .and_then(|c| c.value.clone())
                    .unwrap_or(Value::Empty);
                let got = book
                    .cell(sheet, row, column)
                    .and_then(|c| c.value.clone())
                    .unwrap_or(Value::Empty);
                let same = match (&want, &got) {
                    (Value::Number(a), Value::Number(b)) => {
                        (a - b).abs() <= a.abs().max(1.) * 1e-14
                    }
                    _ => want == got,
                };
                if !same {
                    differences.push(format!(
                        "R{}C{}: Excel={want:?}, engine={got:?}",
                        row + 1,
                        column + 1
                    ));
                }
            }
        }
        assert!(differences.is_empty(), "{}", differences.join("\n"));
    }
}
macro_rules! case {
    ($name:ident) => {
        #[test]
        fn $name() {
            check(include_bytes!(concat!(
                "fixtures/formulon-pivot-calculated/",
                stringify!($name),
                ".xlsx"
            )));
        }
    };
}
case!(calc_items);
case!(calc_items2);
