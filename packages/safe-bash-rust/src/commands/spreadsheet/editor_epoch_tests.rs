// EPOCHTODATE and TO_DATE cases ported from Univer date/{epochtodate,to-date}
// at a7479314fefe0d4adc229433f84a8ef7a295bcc4, Copyright DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer. Additional cases cover native dates and persistence.
use super::{Spreadsheet, Value};
const LIMIT: usize = 10_000_000;

#[test]
fn epoch_univer_values_and_units() {
    for (formula, expected) in [
        ("=EPOCHTODATE(1655906710)", 44734.58692129629),
        ("=EPOCHTODATE(1655906710,2)", 25588.165586921295),
        ("=EPOCHTODATE(1655906710,3)", 25569.019165578702),
        ("=EPOCHTODATE(1655906710,TRUE)", 44734.58692129629),
        ("=EPOCHTODATE(1656356678000410,1)", 19170820453.264008),
        ("=TO_DATE(40826.4375)", 40826.4375),
        ("=TO_DATE({-1})", -1.),
        ("=N(TO_DATE(Z100))", 0.),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let cell = book.cell(0, 0, 0).unwrap();
        let Some(Value::Number(actual)) = cell.value else {
            panic!("{formula}: {}", book.display(0, 0, 0, LIMIT).unwrap())
        };
        assert!(
            (actual - expected).abs() <= expected.abs().max(1.) * 2e-15,
            "{formula}: {actual} != {expected}"
        );
    }
}

#[test]
fn epoch_univer_types_errors_and_scalar_dimensions() {
    for (formula, expected) in [
        ("=EPOCHTODATE(Z100)", "#VALUE!"),
        ("=EPOCHTODATE(\"test\")", "#VALUE!"),
        ("=EPOCHTODATE(TRUE)", "#VALUE!"),
        ("=EPOCHTODATE(#NAME?)", "#NAME?"),
        ("=EPOCHTODATE({1,2})", "#VALUE!"),
        ("=EPOCHTODATE({-1})", "#NUM!"),
        ("=EPOCHTODATE(\"50%\")", "#VALUE!"),
        ("=EPOCHTODATE(0,Z100)", "#NUM!"),
        ("=EPOCHTODATE(0,\"test\")", "#VALUE!"),
        ("=EPOCHTODATE(0,#NAME?)", "#NAME?"),
        ("=EPOCHTODATE(0,{1,2})", "#VALUE!"),
        ("=EPOCHTODATE(0,{-1})", "#NUM!"),
        ("=TO_DATE(\"40826.4375\")", "40826.4375"),
        ("=TO_DATE(\"test\")", "test"),
        ("=TO_DATE(\"50%\")", "50%"),
        ("=TO_DATE(TRUE)", "TRUE"),
        ("=TO_DATE(#NAME?)", "#NAME?"),
        ("=TO_DATE({1,2})", "#VALUE!"),
        ("=ISTEXT(TO_DATE(\"42\"))", "TRUE"),
        ("=ISLOGICAL(TO_DATE(TRUE))", "TRUE"),
        ("=TO_DATE()", "#ERROR!"),
        ("=TO_DATE(1,2)", "#ERROR!"),
        ("=EPOCHTODATE()", "#ERROR!"),
        ("=EPOCHTODATE(0,1,2)", "#ERROR!"),
        ("=EPOCHTODATE(0,)", "#NUM!"),
        ("=EPOCHTODATE(0,4)", "#NUM!"),
        ("=EPOCHTODATE(A:XFD)", "#VALUE!"),
        ("=TO_DATE(A:XFD)", "#VALUE!"),
        ("=EPOCHTODATE(#N/A,A:XFD)", "#N/A"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn epoch_calendar_precision_recalculation_and_roundtrips() {
    for date1904 in [false, true] {
        let mut book = Spreadsheet::new();
        book.options.date1904 = date1904;
        book.edit(
            &[
                (0, 0, 0, "1655906568893"),
                (0, 0, 1, "=EPOCHTODATE(A1,2)"),
                (0, 0, 2, "=TEXT(B1,\"yyyy-mm-dd hh:mm:ss.000\")"),
                (0, 1, 1, "=N(EPOCHTODATE(0))"),
                (0, 2, 1, "=EPOCHTODATE(1000.999,2)=EPOCHTODATE(1000,2)"),
                (0, 3, 1, "=EPOCHTODATE(1000999,3)=EPOCHTODATE(1000,2)"),
                (0, 4, 1, "=EPOCHTODATE(0,1.9)"),
                (0, 5, 1, "=N(TO_DATE(42.5))"),
                (
                    0,
                    6,
                    1,
                    "=TEXT(TO_DATE(40826.4375),\"yyyy-mm-dd hh:mm:ss\")",
                ),
                (0, 7, 1, "=EPOCHTODATE(0,\"2\")=EPOCHTODATE({0},{2})"),
            ],
            LIMIT,
        )
        .unwrap();
        for (stage, mut book) in [
            (
                "JSON",
                Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            ),
            (
                "XLSX",
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            ),
            ("original", book),
        ] {
            for (row, col, expected) in [
                (0, 2, "2022-06-22 14:02:48.893"),
                (1, 1, if date1904 { "24107" } else { "25569" }),
                (2, 1, "TRUE"),
                (3, 1, "TRUE"),
                (4, 1, "1970-01-01 00:00:00"),
                (5, 1, "42.5"),
                (
                    6,
                    1,
                    if date1904 {
                        "2015-10-11 10:30:00"
                    } else {
                        "2011-10-10 10:30:00"
                    },
                ),
                (7, 1, "TRUE"),
            ] {
                assert_eq!(
                    book.display(0, row, col, LIMIT).unwrap(),
                    expected,
                    "{stage} 1904={date1904} {row},{col}"
                );
            }
            assert_eq!(book.input(0, 0, 1), "=EPOCHTODATE(A1,2)");
            book.edit(&[(0, 0, 0, "0")], LIMIT).unwrap();
            assert_eq!(
                book.display(0, 0, 2, LIMIT).unwrap(),
                "1970-01-01 00:00:00.000"
            );
        }
    }
}
