//! Query examples adapted from Google's visualization datasource
//! QueryEngineTest.java at 5a303a08ab5409b75bd819eb05f893cfa0787c3d (Apache-2.0).
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 64 * 1024 * 1024;

fn source() -> Spreadsheet {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "label0"),
            (0, 0, 1, "label1"),
            (0, 0, 2, "label2"),
            (0, 1, 0, "aaa"),
            (0, 1, 1, "222"),
            (0, 1, 2, "TRUE"),
            (0, 2, 0, "ccc"),
            (0, 2, 1, "111"),
            (0, 2, 2, "TRUE"),
            (0, 3, 0, "bbb"),
            (0, 3, 1, "333"),
            (0, 3, 2, "FALSE"),
        ],
        LIMIT,
    )
    .unwrap();
    book
}

fn query(book: &mut Spreadsheet, text: &str) {
    let formula = format!("=QUERY(A1:C4,\"{}\",1)", text.replace('"', "\"\""));
    book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
}

fn check(book: &Spreadsheet, expected: &[&[&str]]) {
    for (row, values) in expected.iter().enumerate() {
        for (column, value) in values.iter().enumerate() {
            assert_eq!(
                book.display(0, row, 5 + column, LIMIT).unwrap(),
                *value,
                "row {row}, column {column}"
            );
        }
    }
}

#[test]
fn google_selection_sorting_and_filter_precedence() {
    let mut book = source();
    query(&mut book, "select A, B order by B desc");
    check(
        &book,
        &[
            &["label0", "label1"],
            &["bbb", "333"],
            &["aaa", "222"],
            &["ccc", "111"],
        ],
    );
    query(
        &mut book,
        "select upper(A), B*2 where C = true and (B > 200 or A = 'ccc') order by B limit 1 offset 1 label upper(A) 'Name', B*2 'Double'",
    );
    check(&book, &[&["Name", "Double"], &["AAA", "444"], &["", ""]]);
}

#[test]
fn google_grouped_aggregates_and_repeated_aggregate_expressions() {
    let mut book = source();
    query(
        &mut book,
        "select C, sum(B), sum(B)+1, avg(B), count(A) group by C label sum(B)+1 'Next'",
    );
    check(
        &book,
        &[
            &["label2", "sum label1", "Next", "avg label1", "count label0"],
            &["FALSE", "333", "334", "333", "1"],
            &["TRUE", "333", "334", "166.5", "2"],
        ],
    );
    book.edit(&[(0, 1, 1, "224")], LIMIT).unwrap();
    check(
        &book,
        &[
            &["label2", "sum label1", "Next", "avg label1", "count label0"],
            &["FALSE", "333", "334", "333", "1"],
            &["TRUE", "335", "336", "167.5", "2"],
        ],
    );
}

#[test]
fn query_pivot_columns_are_sorted_and_missing_intersections_stay_blank() {
    let mut book = source();
    query(&mut book, "select A, sum(B) group by A pivot C");
    check(
        &book,
        &[
            &["label0", "false", "true"],
            &["aaa", "", "222"],
            &["bbb", "333", ""],
            &["ccc", "", "111"],
        ],
    );
}

#[test]
fn query_arrays_headers_mixed_types_and_null_filters() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY({1,"a";2,"b";"wrong","c"},"select Col2 where Col1 is null",0)"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["c"]]);
    book.edit(&[(0, 0, 5, r#"=QUERY({1;2},"select Col1",0)"#)], LIMIT)
        .unwrap();
    check(&book, &[&["1"], &["2"]]);
    book.edit(
        &[(0, 0, 5, r#"=QUERY({"Amount";1;2},"select sum(Col1)")"#)],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["sum Amount"], &["3"]]);
}

#[test]
fn query_language_errors_and_empty_results_are_catchable() {
    let mut book = source();
    for text in [
        "select D",
        "select sum(A)",
        "select A, sum(B)",
        "select B where sum(B) > 1",
        "select A offset 1 limit 1",
        "select A,,B",
        "select A limit -1",
    ] {
        query(&mut book, text);
        assert_eq!(book.display(0, 0, 5, LIMIT).unwrap(), "#VALUE!", "{text}");
    }
    query(&mut book, "select A where B > 999");
    check(&book, &[&["#N/A"]]);
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=IFNA(QUERY(A1:C4,"select A where B > 999",1),"Nothing")"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["Nothing"]]);
}

#[test]
fn query_spills_and_formulas_survive_json_and_xlsx_roundtrips() {
    let mut book = source();
    query(&mut book, "select A, B where B > 200 order by B");
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        check(
            saved,
            &[&["label0", "label1"], &["aaa", "222"], &["bbb", "333"]],
        );
        assert!(saved.input(0, 0, 5).contains("QUERY("));
    }
    book.edit(&[(0, 4, 5, "Occupied")], LIMIT).unwrap();
    book.edit(
        &[(0, 0, 5, r#"=QUERY({1;2;3;4;5},"select Col1",0)"#)],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["#SPILL!"]]);
}

#[test]
fn google_original_temporal_scalar_cases() {
    // DateDiffTest, ToDateTest and TimeComponentExtractorTest testEvaluate.
    // Java's zero-based constructor months are spelled as calendar months here.
    let mut book = Spreadsheet::new();
    for (expression, expected) in [
        ("datediff(date '2008-02-13', date '2008-03-13')", "-29"),
        (
            "datediff(date '2008-02-13', datetime '2008-02-13 09:12:22.333')",
            "0",
        ),
        (
            "datediff(datetime '2008-07-01 09:12:22.333', datetime '2008-11-01 09:12:22.333')",
            "-123",
        ),
        (
            "datediff(datetime '2008-11-01 09:12:22.333', datetime '2008-07-01 09:12:20.333')",
            "123",
        ),
        (
            "datediff(todate(date '2008-02-13'), date '2008-02-13')",
            "0",
        ),
        (
            "datediff(todate(datetime '2008-03-23 09:12:22.333'), date '2008-03-23')",
            "0",
        ),
        (
            "datediff(todate(1234567890000.53421423424), date '2009-02-13')",
            "0",
        ),
        ("datediff(todate(-1234567890000), date '1930-11-18')", "0"),
        ("year(date '2008-08-13')", "2008"),
        ("month(date '2008-08-13')", "7"),
        ("day(date '2008-08-13')", "13"),
        ("year(datetime '2001-03-03 09:12:22.333')", "2001"),
        ("month(datetime '2001-03-03 09:12:22.333')", "2"),
        ("day(datetime '2001-03-03 09:12:22.333')", "3"),
        ("hour(datetime '2001-03-03 09:12:22.333')", "9"),
        ("minute(datetime '2001-03-03 09:12:22.333')", "12"),
        ("second(datetime '2001-03-03 09:12:22.333')", "22"),
        ("millisecond(datetime '2001-03-03 09:12:22.333')", "333"),
        ("hour(timeofday '23:22:21.020')", "23"),
        ("minute(timeofday '23:22:21.020')", "22"),
        ("second(timeofday '23:22:21.020')", "21"),
        ("millisecond(timeofday '23:22:21.020')", "20"),
        ("millisecond(timeofday '09:12:22')", "0"),
    ] {
        let formula =
            format!(r#"=QUERY({{1}},"select {expression} label {expression} 'Value'",0)"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 1, 5, LIMIT).unwrap(),
            expected,
            "{expression}"
        );
    }
    for (date, quarter, weekday) in [
        ("date '2008-02-13'", "1", "4"),
        ("date '2008-05-13'", "2", "3"),
        ("date '2008-09-13'", "3", "7"),
        ("date '2008-12-13'", "4", "7"),
        ("date '2008-06-13'", "2", "6"),
        ("datetime '2001-01-03 09:12:22.333'", "1", "4"),
        ("datetime '2001-04-03 09:12:22.333'", "2", "3"),
        ("datetime '2001-09-03 09:12:22.333'", "3", "2"),
        ("datetime '2001-11-03 09:12:22.333'", "4", "7"),
        ("datetime '2001-08-03 09:12:22.333'", "3", "6"),
    ] {
        let formula = format!(r#"=QUERY({{1}},"select quarter({date}), dayofweek({date})",0)"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 1, 5, LIMIT).unwrap(), quarter, "{date}");
        assert_eq!(book.display(0, 1, 6, LIMIT).unwrap(), weekday, "{date}");
    }
}

#[test]
fn query_temporal_scalars_reject_out_of_calendar_values_without_panicking() {
    let mut book = Spreadsheet::new();
    for input in ["1e100", "-1e100"] {
        book.edit(
            &[
                (0, 0, 0, input),
                (
                    0,
                    0,
                    5,
                    r#"=QUERY(A1,"select year(todate(A)) label year(todate(A)) 'Year'",0)"#,
                ),
            ],
            LIMIT,
        )
        .unwrap();
        check(&book, &[&["Year"], &[""]]);
    }
    for expression in [
        "hour(date '2000-01-01')",
        "year(1)",
        "todate('not a date')",
        "datediff(date '2000-01-01',1)",
    ] {
        let formula = format!(r#"=IFERROR(QUERY({{1}},"select {expression}",0),"Invalid type")"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        check(&book, &[&["Invalid type"]]);
    }
}

#[test]
fn query_whole_columns_keep_sparse_rows_and_recalculate_new_entries() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "Amount"), (0, 1, 0, "2"), (0, 1_000_000, 0, "3")],
        LIMIT,
    )
    .unwrap();
    for header in [",1", ""] {
        let formula = format!(r#"=QUERY(A:C,"select A where A is not null"{header})"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        check(&book, &[&["Amount"], &["2"], &["3"]]);
    }
    book.edit(&[(0, 9, 0, "5")], LIMIT).unwrap();
    check(&book, &[&["Amount"], &["2"], &["5"], &["3"]]);
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A:C,"select sum(A) where A is not null",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["sum Amount"], &["10"]]);
}

#[test]
fn query_preserves_blank_rows_when_the_filter_selects_them() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "Amount"), (0, 2, 0, "3"), (0, 5, 0, "5")],
        LIMIT,
    )
    .unwrap();
    book.edit(
        &[(0, 0, 5, r#"=QUERY(A1:A6,"select A where A is null",1)"#)],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["Amount"], &[""], &[""], &[""]]);
    // Count rows through a nested query so blank outputs cannot be confused
    // with absent spill cells.
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=ROWS(QUERY(A1:A6,"select A where A is null",1))"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["4"]]);
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=ROWS(QUERY(A1:A6,"select A where not (A > 0)",1))"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["4"]]);
}

#[test]
fn query_empty_sparse_sources_report_no_matches() {
    let mut book = Spreadsheet::new();
    for header in [",0", ",1", ""] {
        let formula =
            format!(r#"=IFNA(QUERY(A1:C4,"select A where A is not null"{header}),"No matches")"#);
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        check(&book, &[&["No matches"]]);
    }
}

#[test]
fn query_sparse_rows_preserve_date_types_at_original_coordinates() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(0, 0, 0, "Hire date"), (0, 100_000, 0, "=DATE(2008,8,13)")],
        LIMIT,
    )
    .unwrap();
    book.sheets[0].cells.get_mut(&(100_000, 0)).unwrap().format = Some("yyyy-mm-dd".into());
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=QUERY(A:C,"select year(A), month(A), day(A) where A is not null",1)"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(
        &book,
        &[
            &["year(Hire date)", "month(Hire date)", "day(Hire date)"],
            &["2008", "7", "13"],
        ],
    );
}

#[path = "../spreadsheet_query/google.rs"]
mod google;

#[test]
fn query_single_blank_cell_is_null() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[(
            0,
            0,
            5,
            r#"=IFNA(QUERY(A1,"select A where A is not null",0),"No matches")"#,
        )],
        LIMIT,
    )
    .unwrap();
    check(&book, &[&["No matches"]]);
}

#[test]
fn query_resource_failure_restores_input_and_previous_spill() {
    let mut book = source();
    query(&mut book, "select A, B order by B");
    let before = book.to_json();
    assert!(
        book.edit(
            &[(0, 0, 5, r#"=QUERY(A:C,"select A where A is null",1)"#)],
            LIMIT
        )
        .is_err()
    );
    assert_eq!(book.to_json(), before);
    check(
        &book,
        &[
            &["label0", "label1"],
            &["ccc", "111"],
            &["aaa", "222"],
            &["bbb", "333"],
        ],
    );
    let text = format!("select {}1{}", "(".repeat(1000), ")".repeat(1000));
    let formula = format!(r#"=QUERY(A1:C4,"{text}",1)"#);
    assert!(book.edit(&[(0, 0, 5, &formula)], LIMIT).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn query_string_predicates_are_case_sensitive_and_regexes_match_the_whole_value() {
    let mut book = Spreadsheet::new();
    for (predicate, expected) in [
        ("contains 'oo'", "3"),
        ("starts with 'foo'", "2"),
        ("ends with 'bar'", "1"),
        ("like 'foo%bar'", "1"),
        ("like 'f__'", "1"),
        ("matches 'foo'", "1"),
        ("matches '.*foo.*'", "2"),
        ("matches '['", "None"),
        ("contains 'FOO'", "None"),
    ] {
        let formula = format!(
            r#"=IFNA(ROWS(QUERY({{"foo";"foobar";"Foo"}},"select Col1 where Col1 {predicate}",0)),"None")"#
        );
        book.edit(&[(0, 0, 5, &formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 0, 5, LIMIT).unwrap(),
            expected,
            "{predicate}"
        );
    }
}
