//! ICU date patterns in QUERY must keep their field semantics independently
//! of Excel's context-sensitive number-format tokens. Expectations checked
//! against ICU 74, en_US, UTC; Google ValueFormatterTest's original cases are
//! retained in spreadsheet_query_format.rs (Apache-2.0).
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;

fn query(value: &str, pattern: &str, options: &str) -> String {
    let text = format!("select {value} label {value} '' format {value} \"{pattern}\" {options}");
    format!(r#"=QUERY({{1}},"{}",0)"#, text.replace('"', "\"\""))
}

#[test]
fn query_icu_fields_do_not_inherit_excel_context_rules() {
    for (pattern, expected) in [
        ("MM:mm", "03:07"),
        ("mm", "07"),
        ("HH a", "13 PM"),
        ("hh", "01"),
        ("HH hh KK kk a", "13 01 01 13 PM"),
        ("y yy yyy yyyy yyyyy", "2001 01 2001 2001 02001"),
        ("M MM MMM MMMM MMMMM", "3 03 Mar March M"),
        ("E EE EEE EEEE EEEEE EEEEEE", "Sat Sat Sat Saturday S Sa"),
        ("s S SS SSS SSSS", "22 1 14 142 1420"),
        ("yyyy-MM-dd HH:mm:ss.SSS", "2001-03-03 13:07:22.142"),
        ("yyyy 'at' HH:mm ''", "2001 at 13:07 '"),
        ("D DD DDD", "62 62 062"),
        ("Q QQ QQQ QQQQ QQQQQ", "1 01 Q1 1st quarter 1"),
        ("h:mm a; yyyy", "1:07 PM; 2001"),
        ("LLLLL '日' HH 'o''clock'", "M 日 13 o'clock"),
    ] {
        let mut book = Spreadsheet::new();
        let formula = query("datetime '2001-03-03 13:07:22.142'", pattern, "");
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{pattern}");
        assert!(matches!(
            book.cell(0, 0, 0).unwrap().value,
            Some(Value::Number(_))
        ));
    }
}

#[test]
fn query_date_formats_keep_types_options_and_roundtrips() {
    for (value, pattern, expected) in [
        (
            "timeofday '00:07:22.999'",
            "HH hh KK kk a mm ss.SSSS",
            "00 12 00 24 AM 07 22.9990",
        ),
        (
            "datetime '1597-10-29 01:02:33.142'",
            "y-MM-dd HH:mm:ss.SSS",
            "1597-10-29 01:02:33.142",
        ),
        ("date '2000-12-31'", "D QQQQ", "366 4th quarter"),
        ("date '2000-12-31'", "y Y yy YY", "2000 2001 00 01"),
    ] {
        for date1904 in [false, true] {
            for options in ["", "options no_values"] {
                let mut book = Spreadsheet::new();
                book.options.date1904 = date1904;
                book.edit(
                    &[
                        (0, 0, 0, &query(value, pattern, options)),
                        (0, 1, 0, "=ISNUMBER(A1)"),
                    ],
                    LIMIT,
                )
                .unwrap();
                for saved in [
                    &book,
                    &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                    &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
                ] {
                    assert_eq!(
                        saved.display(0, 0, 0, LIMIT).unwrap(),
                        expected,
                        "{value}: {options}"
                    );
                    assert_eq!(
                        saved.display(0, 1, 0, LIMIT).unwrap(),
                        if options.is_empty() { "TRUE" } else { "FALSE" }
                    );
                }
                book.edit(
                    &[(
                        0,
                        0,
                        0,
                        &query(value, pattern, "options no_values no_format"),
                    )],
                    LIMIT,
                )
                .unwrap();
                assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "");
            }
        }
    }
}

#[test]
fn query_date_format_recalculates_each_result_and_preserves_nested_date_types() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (
                0,
                0,
                0,
                &query(
                    "datetime '2001-03-03 13:07:22.142'",
                    "yyyy-MM-dd HH:mm:ss.SSS",
                    "",
                ),
            ),
            (
                0,
                1,
                0,
                &query(
                    "datetime '2002-04-04 14:08:23.456'",
                    "yyyy-MM-dd HH:mm:ss.SSS",
                    "",
                ),
            ),
            (
                0,
                0,
                2,
                r#"=QUERY(A1:A2,"select A label A '' format A 'MMM d, y HH:mm:ss.SSS'",0)"#,
            ),
            (
                0,
                0,
                3,
                r#"=QUERY(C1:C2,"select year(C) label year(C) ''",0)"#,
            ),
            (0, 0, 4, "=DAY(C1+1)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        book.display(0, 0, 2, LIMIT).unwrap(),
        "Mar 3, 2001 13:07:22.142"
    );
    assert_eq!(
        book.display(0, 1, 2, LIMIT).unwrap(),
        "Apr 4, 2002 14:08:23.456"
    );
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "4");
    book.edit(
        &[(
            0,
            1,
            0,
            &query(
                "datetime '2003-05-05 15:09:24.789'",
                "yyyy-MM-dd HH:mm:ss.SSS",
                "",
            ),
        )],
        LIMIT,
    )
    .unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            saved.display(0, 1, 2, LIMIT).unwrap(),
            "May 5, 2003 15:09:24.789"
        );
        assert_eq!(saved.display(0, 0, 3, LIMIT).unwrap(), "2001");
        assert_eq!(saved.display(0, 1, 3, LIMIT).unwrap(), "2003");
    }
}
