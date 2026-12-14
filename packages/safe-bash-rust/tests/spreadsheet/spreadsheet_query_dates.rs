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

#[test]
fn query_icu_calendar_weeks_and_local_weekdays() {
    // Independently checked with ICU 74 udat_format, en_US/UTC. The first
    // week contains January 1; it can begin in December. Month weeks and
    // weekday occurrences differ when a month does not start on Sunday.
    let cases = [
        ("1900-01-01", "1900 1900 1 01 1 01 1 01 2 02 2 2"),
        ("1900-02-28", "1900 1900 9 09 5 05 4 04 4 04 4 4"),
        ("1900-03-01", "1900 1900 9 09 1 01 1 01 5 05 5 5"),
        ("1970-01-01", "1970 1970 1 01 1 01 1 01 5 05 5 5"),
        ("1999-12-25", "1999 1999 52 52 4 04 4 04 7 07 7 7"),
        ("1999-12-26", "1999 2000 1 01 5 05 4 04 1 01 1 1"),
        ("1999-12-31", "1999 2000 1 01 5 05 5 05 6 06 6 6"),
        ("2000-01-01", "2000 2000 1 01 1 01 1 01 7 07 7 7"),
        ("2000-01-02", "2000 2000 2 02 2 02 1 01 1 01 1 1"),
        ("2000-02-29", "2000 2000 10 10 5 05 5 05 3 03 3 3"),
        ("2000-12-30", "2000 2000 53 53 5 05 5 05 7 07 7 7"),
        ("2000-12-31", "2000 2001 1 01 6 06 5 05 1 01 1 1"),
        ("2001-01-01", "2001 2001 1 01 1 01 1 01 2 02 2 2"),
        ("2004-12-31", "2004 2005 1 01 5 05 5 05 6 06 6 6"),
        ("2005-01-01", "2005 2005 1 01 1 01 1 01 7 07 7 7"),
        ("2005-01-02", "2005 2005 2 02 2 02 1 01 1 01 1 1"),
        ("2005-12-31", "2005 2005 53 53 5 05 5 05 7 07 7 7"),
        ("2006-01-01", "2006 2006 1 01 1 01 1 01 1 01 1 1"),
        ("2016-01-01", "2016 2016 1 01 1 01 1 01 6 06 6 6"),
        ("2016-01-03", "2016 2016 2 02 2 02 1 01 1 01 1 1"),
        ("2016-04-30", "2016 2016 18 18 5 05 5 05 7 07 7 7"),
        ("2016-05-01", "2016 2016 19 19 1 01 1 01 1 01 1 1"),
        ("2016-05-29", "2016 2016 23 23 5 05 5 05 1 01 1 1"),
        ("2016-05-31", "2016 2016 23 23 5 05 5 05 3 03 3 3"),
        ("2016-12-31", "2016 2016 53 53 5 05 5 05 7 07 7 7"),
        ("2017-01-01", "2017 2017 1 01 1 01 1 01 1 01 1 1"),
        ("2020-02-29", "2020 2020 9 09 5 05 5 05 7 07 7 7"),
        ("2022-01-01", "2022 2022 1 01 1 01 1 01 7 07 7 7"),
        ("2022-01-02", "2022 2022 2 02 2 02 1 01 1 01 1 1"),
        ("2028-12-31", "2028 2029 1 01 6 06 5 05 1 01 1 1"),
        ("2100-03-01", "2100 2100 10 10 1 01 1 01 2 02 2 2"),
        ("2400-02-29", "2400 2400 10 10 5 05 5 05 3 03 3 3"),
        ("9999-12-31", "9999 10000 1 01 5 05 5 05 6 06 6 6"),
    ];
    for date1904 in [false, true] {
        for options in ["", "options no_values"] {
            let mut book = Spreadsheet::new();
            book.options.date1904 = date1904;
            let formulas: Vec<_> = cases
                .iter()
                .map(|(date, _)| {
                    query(
                        &format!("date '{date}'"),
                        "y Y w ww W WW F FF e ee c cc",
                        options,
                    )
                })
                .collect();
            let edits: Vec<_> = formulas
                .iter()
                .enumerate()
                .map(|(row, formula)| (0, row, 0, formula.as_str()))
                .collect();
            book.edit(&edits, LIMIT).unwrap();
            for saved in [
                &book,
                &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
                &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
            ] {
                for (row, (date, expected)) in cases.iter().enumerate() {
                    assert_eq!(
                        saved.display(0, row, 0, LIMIT).unwrap(),
                        *expected,
                        "{date} {options} date1904={date1904}"
                    );
                    assert_eq!(
                        matches!(saved.cell(0, row, 0).unwrap().value, Some(Value::Number(_))),
                        options.is_empty()
                    );
                }
            }
        }
    }
}

#[test]
fn query_icu_upstream_standalone_and_short_weekdays() {
    // Ported English formatting cases from ICU release-74-2,
    // icu4c/source/test/intltest/dtfmttst.cpp: TestStandAloneDays,
    // TestShortDays and TestNarrowNames (Unicode-3.0, LICENSE.UNICODE).
    // QUERY parses its own date literals; ICU's inverse parsing is out of scope.
    for (date, long, short, narrow) in [
        ("1970-01-04", "Sunday", "Sun", "S"),
        ("1970-01-05", "Monday", "Mon", "M"),
        ("1970-01-06", "Tuesday", "Tue", "T"),
        ("1970-01-07", "Wednesday", "Wed", "W"),
        ("1970-01-01", "Thursday", "Thu", "T"),
        ("1970-01-02", "Friday", "Fri", "F"),
        ("1970-01-03", "Saturday", "Sat", "S"),
    ] {
        for (pattern, expected) in [
            ("cccc", long),
            ("ccc", short),
            ("ccccc", narrow),
            ("eeee", long),
            ("eee", short),
            ("eeeee", narrow),
        ] {
            let mut book = Spreadsheet::new();
            book.edit(
                &[(0, 0, 0, &query(&format!("date '{date}'"), pattern, ""))],
                LIMIT,
            )
            .unwrap();
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{date}: {pattern}"
            );
        }
    }
    for (date, pattern, expected) in [
        ("2013-01-13", "EEEEEE, MMM d y", "Su, Jan 13 2013"),
        ("2013-01-16", "EEEEEE, MMM d y", "We, Jan 16 2013"),
        ("1970-01-17", "EEEEEE d", "Sa 17"),
        ("1970-01-17", "cccccc d", "Sa 17"),
        ("1970-01-03", "cccccc", "Sa"),
        ("1970-01-03", "eeeeee", "Sa"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[(0, 0, 0, &query(&format!("date '{date}'"), pattern, ""))],
            LIMIT,
        )
        .unwrap();
        assert_eq!(
            book.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{date}: {pattern}"
        );
    }
}

#[test]
fn icu_original_gregorian_calendar_fields() {
    // ICU 74 DateFormatTest::TestFieldPosition, en_US fields from the
    // original 1997-08-13 14:34:12.513 fixture. Zone fields are separate.
    for (pattern, expected) in [
        ("G", "AD"),
        ("GGGG", "Anno Domini"),
        ("u", "1997"),
        ("uuuu", "1997"),
        ("U", "1997"),
        ("UUUU", "1997"),
        ("r", "1997"),
        ("rrrr", "1997"),
        ("g", "2450674"),
        ("gggg", "2450674"),
        ("A", "52452513"),
        ("AAAA", "52452513"),
    ] {
        for date1904 in [false, true] {
            let mut book = Spreadsheet::new();
            book.options.date1904 = date1904;
            book.edit(
                &[(
                    0,
                    0,
                    0,
                    &query("datetime '1997-08-13 14:34:12.513'", pattern, ""),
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
                    saved.display(0, 0, 0, LIMIT).unwrap(),
                    expected,
                    "{pattern}, date1904={date1904}"
                );
                assert!(matches!(
                    saved.cell(0, 0, 0).unwrap().value,
                    Some(Value::Number(_))
                ));
            }
        }
    }
}

#[test]
fn gregorian_calendar_widths_literals_and_text_results_survive_roundtrips() {
    // ICU4J 74.2 SimpleDateFormat, en_US and UTC reference results.
    for (date, pattern, expected) in [
        (
            "1997-08-13 14:34:12.513",
            "G GG GGG GGGG GGGGG GGGGGG",
            "AD AD AD Anno Domini A AD",
        ),
        (
            "1997-08-13 14:34:12.513",
            "U UU UUU UUUU UUUUU",
            "1997 97 1997 1997 01997",
        ),
        (
            "1997-08-13 14:34:12.513",
            "u uu uuu uuuu uuuuu r rr rrrr rrrrr",
            "1997 1997 1997 1997 01997 1997 1997 1997 01997",
        ),
        (
            "1997-08-13 14:34:12.513",
            "g gg gggggggggg A AAAAAAAAAAAA",
            "2450674 2450674 0002450674 52452513 000052452513",
        ),
        (
            "1997-08-13 14:34:12.513",
            "'G='G 'year='UU '/' uu",
            "G=AD year=97 / 1997",
        ),
        (
            "1997-08-13 14:34:12.513",
            "yyyy-MM-dd HH:mm:ss.SSS A",
            "1997-08-13 14:34:12.513 52452513",
        ),
        ("1904-01-01 00:00:00.000", "g A AAAAA", "2416481 0 00000"),
        (
            "9999-12-31 23:59:59.999",
            "G U UU u r g A",
            "AD 9999 99 9999 9999 5373484 86399999",
        ),
    ] {
        for date1904 in [false, true] {
            for options in ["", "options no_values"] {
                let mut book = Spreadsheet::new();
                book.options.date1904 = date1904;
                book.edit(
                    &[(
                        0,
                        0,
                        0,
                        &query(&format!("datetime '{date}'"), pattern, options),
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
                        saved.display(0, 0, 0, LIMIT).unwrap(),
                        expected,
                        "{date}: {pattern}, {options}, date1904={date1904}"
                    );
                    assert_eq!(
                        matches!(saved.cell(0, 0, 0).unwrap().value, Some(Value::Number(_))),
                        options.is_empty()
                    );
                }
            }
        }
    }
}

#[test]
fn icu_original_am_pm_midnight_noon() {
    // ICU 74 DateFormatTest::TestAmPmMidnightNoon, English and UTC.
    // All active formatting expectations; commented-out midnight forms are omitted.
    for (date, pattern, expected) in [
        ("2015-11-13 00:00:00", "hh:mm:ss bbb", "12:00:00 AM"),
        ("2015-11-13 00:00:30", "hh:mm:ss bbb", "12:00:30 AM"),
        ("2015-11-13 00:30:00", "hh:mm:ss bbb", "12:30:00 AM"),
        ("2015-11-13 06:00:00", "hh:mm:ss bbb", "06:00:00 AM"),
        ("2015-11-13 12:00:00", "hh:mm:ss bbb", "12:00:00 noon"),
        ("2015-11-13 18:00:00", "hh:mm:ss bbb", "06:00:00 PM"),
        ("2015-11-13 00:00:00", "hh:mm bbb", "12:00 AM"),
        ("2015-11-13 00:00:30", "hh:mm bbb", "12:00 AM"),
        ("2015-11-13 00:30:00", "hh:mm bbb", "12:30 AM"),
        ("2015-11-13 12:00:00", "hh:mm bbb", "12:00 noon"),
        ("2015-11-13 00:00:00", "hh bbb", "12 AM"),
        ("2015-11-13 00:00:30", "hh bbb", "12 AM"),
        ("2015-11-13 00:30:00", "hh bbb", "12 AM"),
        ("2015-11-13 12:00:00", "hh bbb", "12 noon"),
        ("2015-11-13 00:00:00", "hh:mm b", "12:00 AM"),
        ("2015-11-13 00:00:30", "hh:mm b", "12:00 AM"),
        ("2015-11-13 00:30:00", "hh:mm b", "12:30 AM"),
        ("2015-11-13 12:00:00", "hh:mm b", "12:00 noon"),
        ("2015-11-13 00:00:00", "hh b", "12 AM"),
        ("2015-11-13 00:00:30", "hh b", "12 AM"),
        ("2015-11-13 00:30:00", "hh b", "12 AM"),
        ("2015-11-13 12:00:00", "hh b", "12 noon"),
        ("2015-11-13 00:00:00", "hh:mm:ss bbbb", "12:00:00 AM"),
        ("2015-11-13 00:00:30", "hh:mm:ss bbbb", "12:00:30 AM"),
        ("2015-11-13 00:30:00", "hh:mm:ss bbbb", "12:30:00 AM"),
        ("2015-11-13 06:00:00", "hh:mm:ss bbbb", "06:00:00 AM"),
        ("2015-11-13 12:00:00", "hh:mm:ss bbbb", "12:00:00 noon"),
        ("2015-11-13 18:00:00", "hh:mm:ss bbbb", "06:00:00 PM"),
        ("2015-11-13 00:00:00", "hh:mm bbbb", "12:00 AM"),
        ("2015-11-13 00:00:30", "hh:mm bbbb", "12:00 AM"),
        ("2015-11-13 00:30:00", "hh:mm bbbb", "12:30 AM"),
        ("2015-11-13 00:00:00", "hh bbbb", "12 AM"),
        ("2015-11-13 00:00:30", "hh bbbb", "12 AM"),
        ("2015-11-13 00:30:00", "hh bbbb", "12 AM"),
        ("2015-11-13 00:00:00", "hh:mm:ss bbbbb", "12:00:00 a"),
        ("2015-11-13 00:00:30", "hh:mm:ss bbbbb", "12:00:30 a"),
        ("2015-11-13 00:30:00", "hh:mm:ss bbbbb", "12:30:00 a"),
        ("2015-11-13 06:00:00", "hh:mm:ss bbbbb", "06:00:00 a"),
        ("2015-11-13 12:00:00", "hh:mm:ss bbbbb", "12:00:00 n"),
        ("2015-11-13 18:00:00", "hh:mm:ss bbbbb", "06:00:00 p"),
        ("2015-11-13 00:00:00", "hh:mm bbbbb", "12:00 a"),
        ("2015-11-13 00:00:30", "hh:mm bbbbb", "12:00 a"),
        ("2015-11-13 00:30:00", "hh:mm bbbbb", "12:30 a"),
        ("2015-11-13 00:00:00", "hh bbbbb", "12 a"),
        ("2015-11-13 00:00:30", "hh bbbbb", "12 a"),
        ("2015-11-13 00:30:00", "hh bbbbb", "12 a"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[(0, 0, 0, &query(&format!("datetime '{date}'"), pattern, ""))],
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
                "{date}: {pattern}"
            );
            assert!(matches!(
                saved.cell(0, 0, 0).unwrap().value,
                Some(Value::Number(_))
            ));
        }
    }
}

#[test]
fn icu_original_flexible_day_period() {
    // ICU 74 DateFormatTest::TestFlexibleDayPeriod, English and UTC.
    // All active formatting expectations; commented-out midnight forms are omitted.
    for (date, pattern, expected) in [
        ("2015-11-13 00:00:00", "hh:mm:ss BBB", "12:00:00 at night"),
        ("2015-11-13 00:00:30", "hh:mm:ss BBB", "12:00:30 at night"),
        ("2015-11-13 00:30:00", "hh:mm:ss BBB", "12:30:00 at night"),
        (
            "2015-11-13 06:00:00",
            "hh:mm:ss BBB",
            "06:00:00 in the morning",
        ),
        ("2015-11-13 12:00:00", "hh:mm:ss BBB", "12:00:00 noon"),
        (
            "2015-11-13 18:00:00",
            "hh:mm:ss BBB",
            "06:00:00 in the evening",
        ),
        ("2015-11-13 00:00:00", "hh:mm BBB", "12:00 at night"),
        ("2015-11-13 00:00:30", "hh:mm BBB", "12:00 at night"),
        ("2015-11-13 00:30:00", "hh:mm BBB", "12:30 at night"),
        ("2015-11-13 00:00:00", "hh BBB", "12 at night"),
        ("2015-11-13 00:00:30", "hh BBB", "12 at night"),
        ("2015-11-13 00:30:00", "hh BBB", "12 at night"),
        ("2015-11-13 00:00:00", "hh:mm:ss BBBB", "12:00:00 at night"),
        ("2015-11-13 00:00:30", "hh:mm:ss BBBB", "12:00:30 at night"),
        ("2015-11-13 00:30:00", "hh:mm:ss BBBB", "12:30:00 at night"),
        (
            "2015-11-13 06:00:00",
            "hh:mm:ss BBBB",
            "06:00:00 in the morning",
        ),
        ("2015-11-13 12:00:00", "hh:mm:ss BBBB", "12:00:00 noon"),
        (
            "2015-11-13 18:00:00",
            "hh:mm:ss BBBB",
            "06:00:00 in the evening",
        ),
        ("2015-11-13 00:00:00", "hh:mm BBBB", "12:00 at night"),
        ("2015-11-13 00:00:30", "hh:mm BBBB", "12:00 at night"),
        ("2015-11-13 00:30:00", "hh:mm BBBB", "12:30 at night"),
        ("2015-11-13 00:00:00", "hh BBBB", "12 at night"),
        ("2015-11-13 00:00:30", "hh BBBB", "12 at night"),
        ("2015-11-13 00:30:00", "hh BBBB", "12 at night"),
        ("2015-11-13 00:00:00", "hh:mm:ss BBBBB", "12:00:00 at night"),
        ("2015-11-13 00:00:30", "hh:mm:ss BBBBB", "12:00:30 at night"),
        ("2015-11-13 00:30:00", "hh:mm:ss BBBBB", "12:30:00 at night"),
        (
            "2015-11-13 06:00:00",
            "hh:mm:ss BBBBB",
            "06:00:00 in the morning",
        ),
        ("2015-11-13 12:00:00", "hh:mm:ss BBBBB", "12:00:00 n"),
        (
            "2015-11-13 18:00:00",
            "hh:mm:ss BBBBB",
            "06:00:00 in the evening",
        ),
        ("2015-11-13 00:00:00", "hh:mm BBBBB", "12:00 at night"),
        ("2015-11-13 00:00:30", "hh:mm BBBBB", "12:00 at night"),
        ("2015-11-13 00:30:00", "hh:mm BBBBB", "12:30 at night"),
        ("2015-11-13 00:00:00", "hh BBBBB", "12 at night"),
        ("2015-11-13 00:00:30", "hh BBBBB", "12 at night"),
        ("2015-11-13 00:30:00", "hh BBBBB", "12 at night"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[(0, 0, 0, &query(&format!("datetime '{date}'"), pattern, ""))],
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
                "{date}: {pattern}"
            );
            assert!(matches!(
                saved.cell(0, 0, 0).unwrap().value,
                Some(Value::Number(_))
            ));
        }
    }
}

#[test]
fn day_periods_follow_displayed_precision_quoting_and_wide_fallbacks() {
    // ICU4J 74.2 SimpleDateFormat, en_US and UTC reference results.
    for (date, pattern, expected) in [
        ("2015-11-13 12:30:30.513", "h b", "12 noon"),
        ("2015-11-13 12:30:30.513", "h:mm b", "12:30 PM"),
        ("2015-11-13 12:30:30.513", "h:mm:ss b", "12:30:30 PM"),
        ("2015-11-13 12:30:30.513", "b 'm' 's'", "noon m s"),
        ("2015-11-13 12:30:30.513", "B ''m", "in the afternoon '30"),
        ("2015-11-13 12:30:30.513", "B b a", "noon noon PM"),
        ("2015-11-13 12:00:01.001", "b h:mm:ss", "PM 12:00:01"),
        ("2015-11-13 12:01:00.999", "B s", "noon 0"),
        ("2015-11-13 12:00:00.500", "b SSS", "noon 500"),
        ("2015-11-13 00:00:00.000", "B", "at night"),
        ("2015-11-13 06:00:00.000", "B", "in the morning"),
        ("2015-11-13 18:00:00.000", "B", "in the evening"),
        ("2015-11-13 21:00:00.000", "B", "at night"),
        ("2015-11-13 12:00:00.000", "bbbbb", "n"),
        ("2015-11-13 12:00:00.000", "bbbbbb", "noon"),
        ("2015-11-13 13:00:00.000", "bbbbbb", "p"),
        ("2015-11-13 13:00:00.000", "aaaaaa", "p"),
    ] {
        for date1904 in [false, true] {
            for options in ["", "options no_values"] {
                let mut book = Spreadsheet::new();
                book.options.date1904 = date1904;
                book.edit(
                    &[(
                        0,
                        0,
                        0,
                        &query(&format!("datetime '{date}'"), pattern, options),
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
                        saved.display(0, 0, 0, LIMIT).unwrap(),
                        expected,
                        "{date}: {pattern}, {options}, date1904={date1904}"
                    );
                    assert_eq!(
                        matches!(saved.cell(0, 0, 0).unwrap().value, Some(Value::Number(_))),
                        options.is_empty()
                    );
                }
            }
        }
    }
}
