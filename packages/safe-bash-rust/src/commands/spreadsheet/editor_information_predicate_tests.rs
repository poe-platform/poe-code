// Cases ported from Univer information/{isdate,isemail,isurl}/__tests__
// a7479314fefe0d4adc229433f84a8ef7a295bcc4, Copyright DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer. Additional cases exercise native cell references,
// calendar boundaries, syntax validation and saved workbook recalculation.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn information_checks_expand_only_inside_arrayformula_and_keep_cell_formats() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "42"),
            (0, 1, 0, "42"),
            (0, 2, 0, "=1/0"),
            (0, 3, 0, "'2024-02-29"),
            (0, 0, 1, "=ARRAYFORMULA(ISDATE(A1:A4))"),
            (
                0,
                0,
                2,
                "=ARRAYFORMULA(ISEMAIL({\"a@example.xyz\";\"invalid\";1/0}))",
            ),
            (
                0,
                0,
                3,
                "=ARRAYFORMULA(ISURL({\"example.xyz\";\"invalid\";1/0}))",
            ),
            (
                0,
                0,
                4,
                "=ARRAYFORMULA(ISDATE(QUERY(A1:A1,\"select A\",0)))",
            ),
            (0, 0, 5, "=ISDATE(A1:A4)"),
        ],
        LIMIT,
    )
    .unwrap();
    book.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some("yyyy-mm-dd".into());
    book.edit(&[], LIMIT).unwrap();
    for (column, expected) in [
        (1, vec!["TRUE", "FALSE", "#DIV/0!", "TRUE"]),
        (2, vec!["TRUE", "FALSE", "#DIV/0!"]),
        (3, vec!["TRUE", "FALSE", "#DIV/0!"]),
        (5, vec!["#VALUE!"]),
    ] {
        for (row, expected) in expected.into_iter().enumerate() {
            assert_eq!(
                book.display(0, row, column, LIMIT).unwrap(),
                expected,
                "row={row}, column={column}"
            );
        }
    }
    // QUERY attaches date formatting to its output matrix.
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "TRUE");
}

#[test]
fn native_xlsx_import_invalidates_date_checks_and_dependents_unless_manual() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "=ISDATE(\"Feb 29\")"), (0, 0, 1, "=NOT(A1)")],
        LIMIT,
    )
    .unwrap();
    let json = book.to_json();
    for manual in [true, false] {
        let mut book = Spreadsheet::from_json(&json, LIMIT).unwrap();
        let mut work = LIMIT;
        let affected =
            super::formulas::xlsx_recalculate(&mut book.sheets, &book.options, manual, &mut work)
                .unwrap();
        for column in 0..2 {
            assert_eq!(
                affected.contains(&(0, 0, column)),
                !manual,
                "manual={manual}, column={column}"
            );
            assert_eq!(book.sheets[0].cells[&(0, column)].value.is_some(), manual);
        }
    }
}

#[test]
fn email_and_url_syntax_covers_documented_protocols_and_current_domains() {
    // Google help 3256501/3256503 explicitly lists .xyz, gopher and telnet;
    // Univer's old top-level-domain list does not include .xyz.
    for (formula, expected) in [
        ("=ISEMAIL(\"janesmith@yourname.xyz\")", "TRUE"),
        ("=ISEMAIL(\"person+tag@example.dev\")", "TRUE"),
        ("=ISEMAIL(\"a..b@example.com\")", "FALSE"),
        ("=ISEMAIL(\"a@-bad.com\")", "FALSE"),
        ("=ISEMAIL(\"a@localhost\")", "FALSE"),
        ("=ISEMAIL(\"a@@example.com\")", "FALSE"),
        ("=ISEMAIL(\" a@example.com\")", "FALSE"),
        ("=ISEMAIL(REPT(\"a\",65)&\"@example.com\")", "FALSE"),
        ("=ISURL(\"http://www.google.com\")", "TRUE"),
        ("=ISURL(\"www.google.com\")", "TRUE"),
        ("=ISURL(\"google.com\")", "TRUE"),
        ("=ISURL(\"www.abc.xyz\")", "TRUE"),
        ("=ISURL(\" https://example.app/path?q=1#part \" )", "TRUE"),
        ("=ISURL(\"gopher://example.org/1\")", "TRUE"),
        ("=ISURL(\"telnet://example.org:23\")", "TRUE"),
        ("=ISURL(\"ftp://example.org/file\")", "TRUE"),
        ("=ISURL(\"mailto:person@example.xyz\")", "TRUE"),
        ("=ISURL(\"news:comp.lang.rust\")", "TRUE"),
        ("=ISURL(\"aim:goim?screenname=test\")", "TRUE"),
        ("=ISURL(\"https://127.0.0.1:8080/path\")", "TRUE"),
        ("=ISURL(\"https://[::1]/\")", "TRUE"),
        ("=ISURL(\"https://user:pass@example.org/path\")", "TRUE"),
        ("=ISURL(\"https://example.com:70000\")", "FALSE"),
        ("=ISURL(\"https://[not-ipv6]/\")", "FALSE"),
        ("=ISURL(\"https://example..com\")", "FALSE"),
        ("=ISURL(\"javascript:alert(1)\")", "FALSE"),
        ("=ISURL(\"https://example.com/a b\")", "FALSE"),
        ("=ISURL(\"\")", "FALSE"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn isdate_recalculates_yearless_dates_and_format_changes() {
    use super::formulas::clock;
    let (mut book, xlsx) = clock::with_time(1706745600000., || {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "=ISDATE(\"Feb 29\")"),
                (0, 0, 1, "42"),
                (0, 0, 2, "=ISDATE(B1)"),
            ],
            LIMIT,
        )
        .unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "TRUE");
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "FALSE");
        let xlsx = book.export_xlsx(LIMIT).unwrap();
        (book, xlsx)
    });
    clock::with_time(1738368000000., || {
        let imported = Spreadsheet::import_xlsx(&xlsx, LIMIT).unwrap();
        assert_eq!(imported.display(0, 0, 0, LIMIT).unwrap(), "FALSE");
        book.sheets[0].cells.get_mut(&(0, 1)).unwrap().format = Some("[h]:mm:ss".into());
        book.edit(&[], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "FALSE");
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "TRUE");
        book.sheets[0].cells.get_mut(&(0, 1)).unwrap().format = Some("0.00".into());
        book.edit(&[], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "FALSE");
    });
    clock::with_time(f64::NAN, || {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "=ISDATE(\"2024-02-29\")"),
                (0, 1, 0, "=ISEMAIL(\"a@example.xyz\")"),
                (0, 2, 0, "=ISURL(\"example.xyz\")"),
            ],
            LIMIT,
        )
        .unwrap();
        for row in 0..3 {
            assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), "TRUE");
        }
    });
}

#[test]
fn information_predicates_univer_scalar_types_errors_and_arrays() {
    for (formula, expected) in [
        ("=ISDATE(\"2012-2-2\")", "TRUE"),
        ("=ISDATE(40826.4375)", "FALSE"),
        ("=ISDATE(\"test\")", "FALSE"),
        ("=ISDATE(\"50%\")", "FALSE"),
        ("=ISDATE(\"31/01/2024\")", "FALSE"),
        ("=ISDATE(Z100)", "FALSE"),
        ("=ISDATE(TRUE)", "FALSE"),
        ("=ISDATE(#NAME?)", "#NAME?"),
        ("=ISDATE({1,2})", "#VALUE!"),
        ("=ISDATE({-1})", "FALSE"),
        ("=ISEMAIL(\"developer@univer.ai\")", "TRUE"),
        ("=ISEMAIL(1)", "FALSE"),
        ("=ISEMAIL(Z100)", "FALSE"),
        ("=ISEMAIL(TRUE)", "FALSE"),
        ("=ISEMAIL(#NAME?)", "#NAME?"),
        ("=ISEMAIL({1,2})", "#VALUE!"),
        ("=ISEMAIL({\"noreply@google.com\"})", "TRUE"),
        ("=ISEMAIL(\"johndoe@yourname.com\")", "TRUE"),
        ("=ISEMAIL(REPT(\"abcde\",50)&\"@univer.com\")", "FALSE"),
        ("=ISURL(\"univer.ai\")", "TRUE"),
        ("=ISURL(1)", "FALSE"),
        ("=ISURL(Z100)", "FALSE"),
        ("=ISURL(TRUE)", "FALSE"),
        ("=ISURL(#NAME?)", "#NAME?"),
        ("=ISURL({1,2})", "#VALUE!"),
        ("=ISURL(REPT(\"abcde\",200)&\".univer.ai\")", "FALSE"),
        ("=ISDATE()", "#ERROR!"),
        ("=ISEMAIL(1,2)", "#ERROR!"),
        ("=ISURL()", "#ERROR!"),
        ("=ISDATE(A:XFD)", "#VALUE!"),
        ("=ISEMAIL(A:XFD)", "#VALUE!"),
        ("=ISURL(A:XFD)", "#VALUE!"),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn isdate_checks_formats_calendar_systems_and_current_year() {
    for date1904 in [false, true] {
        let mut book = Spreadsheet::new();
        book.options.date1904 = date1904;
        book.edit(&[(0, 0, 0, "40826.4375"), (0, 1, 0, "40826.4375")], LIMIT)
            .unwrap();
        book.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some("yyyy-mm-dd hh:mm:ss".into());
        book.sheets[0].cells.get_mut(&(1, 0)).unwrap().format = Some("0.00%".into());
        for (row, formula, expected) in [
            (0, "=ISDATE(A1)", "TRUE"),
            (1, "=ISDATE(A2)", "FALSE"),
            (2, "=ISDATE(DATE(2024,1,31))", "TRUE"),
            (3, "=ISDATE(TO_DATE(42))", "TRUE"),
            (4, "=ISDATE(EPOCHTODATE(0))", "TRUE"),
            (
                5,
                "=ISDATE(\"01/01/1900\")",
                if date1904 { "FALSE" } else { "TRUE" },
            ),
            (6, "=ISDATE(\"01/01/1904\")", "TRUE"),
            (7, "=ISDATE(\"2023-02-29\")", "FALSE"),
            (8, "=ISDATE(\"2024-02-29\")", "TRUE"),
            (9, "=ISDATE(\"12:30\")", "TRUE"),
            (10, "=ISDATE(\"July 20 1969\")", "TRUE"),
            (11, "=ISDATE(\"July\")", "FALSE"),
            (15, "=ISDATE(\"1969-20-07\")", "TRUE"),
            (12, "=ISDATE(\"Feb 30\")", "FALSE"),
            (13, "=ISDATE(\"42\")", "FALSE"),
            (14, "=ISDATE(A1:A1)", "TRUE"),
        ] {
            book.edit(&[(0, row, 1, formula)], LIMIT).unwrap();
            assert_eq!(
                book.display(0, row, 1, LIMIT).unwrap(),
                expected,
                "{formula} date1904={date1904}"
            );
        }
    }
    for (now, leap) in [(1706745600000., "TRUE"), (1738368000000., "FALSE")] {
        super::formulas::clock::with_time(now, || {
            let mut book = Spreadsheet::new();
            book.edit(
                &[
                    (0, 0, 0, "=ISDATE(\"Feb 29\")"),
                    (0, 1, 0, "=ISDATE(\"July 20\")"),
                ],
                LIMIT,
            )
            .unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), leap);
            assert_eq!(book.display(0, 1, 0, LIMIT).unwrap(), "TRUE");
        });
    }
}

#[test]
fn information_predicates_recalculate_through_json_and_xlsx() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "'2024-02-29"),
            (0, 1, 0, "person+tag@example.xyz"),
            (0, 2, 0, "https://example.xyz/path?q=1#part"),
            (0, 0, 1, "=ISDATE(A1)"),
            (0, 1, 1, "=ISEMAIL(A2)"),
            (0, 2, 1, "=ISURL(A3)"),
            (0, 3, 1, "=ISEMAIL(1/0)"),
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
        for row in 0..3 {
            assert_eq!(
                book.display(0, row, 1, LIMIT).unwrap(),
                "TRUE",
                "{stage} {row}"
            );
        }
        assert_eq!(book.display(0, 3, 1, LIMIT).unwrap(), "#DIV/0!");
        book.edit(
            &[
                (0, 0, 0, "'2023-02-29"),
                (0, 1, 0, "missing-at.example.com"),
                (0, 2, 0, "not a url"),
            ],
            LIMIT,
        )
        .unwrap();
        for row in 0..3 {
            assert_eq!(
                book.display(0, row, 1, LIMIT).unwrap(),
                "FALSE",
                "{stage} {row}"
            );
        }
    }
}
