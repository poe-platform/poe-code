// Google SPARKLINE examples: https://support.google.com/docs/answer/3093289.
// Rendering reuses the LibreOffice-derived kernel and its conformance tests.
use super::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;
#[test]
fn sparkline_formulas_are_graphical_results_and_preserve_source_errors() {
    let mut b = Spreadsheet::new();
    for (formula, expected) in [
        ("=SPARKLINE({1,3,2})", ""),
        (
            r#"=SPARKLINE({1,3,2},{"charttype","column";"axis",TRUE;"axiscolor","red"})"#,
            "",
        ),
        (r#"=SPARKLINE({1,3,2},{"charttype","bar";"max",40})"#, ""),
        (r#"=SPARKLINE({-1,0,2},{"charttype","winloss"})"#, ""),
        ("=SPARKLINE({1,#DIV/0!,2})", "#DIV/0!"),
        ("=SPARKLINE()", "#ERROR!"),
        ("=SPARKLINE({1,2},1,2)", "#ERROR!"),
        (r#"=SPARKLINE({1,2},{"charttype","pie"})"#, "#VALUE!"),
        (
            r#"=SPARKLINE({1,2},{"color","url(javascript:bad)"})"#,
            "#VALUE!",
        ),
    ] {
        b.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn sparkline_options_references_xy_data_and_spills_recalculate() {
    use super::{SparklineKind, SparklineOption};
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "2"),
            (0, 1, 0, "5"),
            (0, 2, 0, "-3"),
            (0, 0, 2, "charttype"),
            (0, 0, 3, "column"),
            (0, 1, 2, "color"),
            (0, 1, 3, "red"),
            (0, 0, 5, "=SPARKLINE(A1:A3,C1:D4)"),
            (0, 0, 6, "=F1"),
            (0, 0, 7, "=HSTACK(F1,F1)"),
            (0, 0, 10, "=TYPE(F1)"),
        ],
        LIMIT,
    )
    .unwrap();
    let chart = b.formula_sparkline(0, 0, 5).unwrap();
    assert_eq!(chart.kind, SparklineKind::Column);
    assert_eq!(chart.points, [[0., 2.], [1., 5.], [2., -3.]]);
    assert_eq!(
        chart.options.get("color"),
        Some(&SparklineOption::Text("#FF0000".into()))
    );
    for col in [6, 7, 8] {
        assert_eq!(b.formula_sparkline(0, 0, col), Some(chart));
    }
    assert_eq!(b.display(0, 0, 10, LIMIT).unwrap(), "128");
    b.edit(&[(0, 0, 0, "7"), (0, 0, 3, "winloss")], LIMIT)
        .unwrap();
    assert_eq!(
        b.formula_sparkline(0, 0, 6).unwrap().kind,
        SparklineKind::WinLoss
    );
    assert_eq!(b.formula_sparkline(0, 0, 8).unwrap().points[0], [0., 7.]);
    b.edit(&[(0, 2, 5, "=SPARKLINE({2,7;4,9;8,3})")], LIMIT)
        .unwrap();
    assert_eq!(
        b.formula_sparkline(0, 2, 5).unwrap().points,
        [[2., 7.], [4., 9.], [8., 3.]]
    );
    let reopened = Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap();
    assert_eq!(
        reopened.formula_sparkline(0, 0, 8),
        b.formula_sparkline(0, 0, 8)
    );
    let reopened = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        reopened.formula_sparkline(0, 2, 5),
        b.formula_sparkline(0, 2, 5)
    );
}

#[test]
fn sparkline_empty_and_nonnumeric_policies_do_not_parse_text_as_numbers() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "2"),
            (0, 2, 0, "'99"),
            (0, 3, 0, "4"),
            (
                0,
                0,
                2,
                r#"=SPARKLINE(A1:A4,{"empty","ignore";"nan","ignore"})"#,
            ),
            (
                0,
                1,
                2,
                r#"=SPARKLINE(A1:A4,{"empty","zero";"nan","convert"})"#,
            ),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        b.formula_sparkline(0, 0, 2).unwrap().points,
        [[0., 2.], [1., 4.]]
    );
    assert_eq!(
        b.formula_sparkline(0, 1, 2).unwrap().points,
        [[0., 2.], [1., 0.], [2., 0.], [3., 4.]]
    );
}

#[test]
fn wrapped_google_formulas_recover_and_errors_remove_old_graphical_results() {
    let mut b = Spreadsheet::new();
    b.edit(&[(0,0,0,r#"=IFERROR(__xludf.DUMMYFUNCTION("SPARKLINE({2,3,4},{""charttype"",""bar"";""max"",20})"),"")"#)],LIMIT).unwrap();
    let mut b = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        b.formula_sparkline(0, 0, 0).unwrap().kind,
        super::SparklineKind::Bar
    );
    b.edit(
        &[(
            0,
            0,
            0,
            r#"=SPARKLINE(GOOGLEFINANCE("NASDAQ:GOOG","price"))"#,
        )],
        LIMIT,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "#N/A");
    assert!(b.formula_sparkline(0, 0, 0).is_none());
    b.edit(&[(0, 0, 0, "=IFERROR(SPARKLINE({1,#N/A}),42)")], LIMIT)
        .unwrap();
    assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "42");
}

#[test]
fn comparing_a_graph_is_a_catchable_cell_error_not_a_failed_calculation() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "=SPARKLINE({1,2})=1"),
            (0, 1, 0, "=IFERROR(SPARKLINE({1,2})=1,7)"),
            (0, 2, 0, "=IFERROR(SPARKLINE({1,2})+1,8)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "#VALUE!");
    assert_eq!(b.display(0, 1, 0, LIMIT).unwrap(), "7");
    assert_eq!(b.display(0, 2, 0, LIMIT).unwrap(), "8");
}

#[test]
fn graphical_references_do_not_abort_ordinary_formula_consumers() {
    let mut b = Spreadsheet::new();
    b.edit(&[(0, 0, 0, "=SPARKLINE({1,2})")], LIMIT).unwrap();
    for expression in [
        "SUM(A1)",
        "AVERAGE(A1)",
        "COUNT(A1)",
        "COUNTA(A1)",
        "MIN(A1)",
        "MAX(A1)",
        "N(A1)",
        "T(A1)",
        "VALUE(A1)",
        "TEXT(A1,\"0\")",
        "LOWER(A1)",
        "IF(A1,1,0)",
        "IFERROR(A1+1,7)",
        "IFERROR(A1=1,7)",
        "ISERROR(A1)",
        "ISNUMBER(A1)",
        "ISTEXT(A1)",
        "ISBLANK(A1)",
        "INDEX(A1:A2,1)",
        "MATCH(A1,A1:A2,0)",
    ] {
        b.edit(&[(0, 0, 2, &format!("={expression}"))], LIMIT)
            .unwrap_or_else(|e| panic!("{expression}: {e}"));
        assert!(b.display(0, 0, 2, LIMIT).is_ok(), "{expression}");
    }
}

#[test]
fn sparkline_blank_option_rows_survive_joined_arrays_and_excel_import() {
    // Public Sheets example, Options!L8: joined option columns include unused
    // rows. Their materialized zero pairs must not invalidate the chart.
    // https://www.benlcollins.com/spreadsheets/sparklines-in-google-sheets/
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "2"),
            (0, 1, 0, "5"),
            (0, 0, 2, "charttype"),
            (0, 0, 3, "bar"),
            (0, 2, 2, "max"),
            (0, 2, 3, "10"),
            (0, 0, 5, "=SPARKLINE(A1:A2,C1:D5)"),
            (0, 1, 5, "=SPARKLINE(A1:A2,{C1:C5,D1:D5})"),
        ],
        LIMIT,
    )
    .unwrap();
    assert!(b.formula_sparkline(0, 0, 5).is_some());
    assert_eq!(b.formula_sparkline(0, 1, 5), b.formula_sparkline(0, 0, 5));
    let wrapper = r#"=IFERROR(__xludf.DUMMYFUNCTION("SPARKLINE(A1:A2,{C1:C5,D1:D5})"),"")"#;
    b.edit(&[(0, 2, 5, wrapper)], LIMIT).unwrap();
    let mut b = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for row in 0..3 {
        assert_eq!(b.formula_sparkline(0, row, 5), b.formula_sparkline(0, 0, 5));
    }
    b.edit(&[(0, 1, 2, "color1"), (0, 1, 3, "red")], LIMIT)
        .unwrap();
    assert_eq!(
        b.formula_sparkline(0, 2, 5).unwrap().options.get("color1"),
        Some(&super::SparklineOption::Text("#FF0000".into()))
    );
    b.edit(&[(0, 2, 3, "0")], LIMIT).unwrap();
    for row in 0..3 {
        assert_eq!(b.display(0, row, 5, LIMIT).unwrap(), "#VALUE!");
    }
    b.edit(&[(0, 2, 3, "10")], LIMIT).unwrap();
    b.edit(&[(0, 4, 3, "=1/0")], LIMIT).unwrap();
    for row in 0..3 {
        assert_eq!(b.display(0, row, 5, LIMIT).unwrap(), "#DIV/0!");
        assert!(b.formula_sparkline(0, row, 5).is_none());
    }
    b.edit(&[(0, 4, 3, "")], LIMIT).unwrap();
    assert!(b.formula_sparkline(0, 2, 5).is_some());
    let reopened = Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap();
    assert_eq!(
        reopened.formula_sparkline(0, 2, 5),
        b.formula_sparkline(0, 2, 5)
    );
}

#[test]
fn sparkline_blank_data_is_unavailable_but_explicit_zeros_are_values() {
    // Public Sheets example, Bars!B17, saves #N/A for the empty A17 source.
    // Zero substitution applies to gaps in a series, not missing data.
    let mut b = Spreadsheet::new();
    for chart in ["line", "column", "winloss", "bar"] {
        let source = if chart == "bar" { "A1" } else { "A1:A2" };
        for empty in ["zero", "ignore"] {
            let formula =
                format!(r#"=SPARKLINE({source},{{"charttype","{chart}";"empty","{empty}"}})"#);
            b.edit(&[(0, 0, 0, ""), (0, 1, 0, ""), (0, 0, 3, &formula)], LIMIT)
                .unwrap();
            assert_eq!(b.display(0, 0, 3, LIMIT).unwrap(), "#N/A", "{formula}");
            assert!(b.formula_sparkline(0, 0, 3).is_none());
            b.edit(&[(0, 0, 0, "0"), (0, 1, 0, "0")], LIMIT).unwrap();
            assert!(b.formula_sparkline(0, 0, 3).is_some(), "{formula}");
            b.edit(&[(0, 0, 0, "=1/0")], LIMIT).unwrap();
            assert_eq!(b.display(0, 0, 3, LIMIT).unwrap(), "#DIV/0!");
        }
    }
    b.edit(
        &[
            (0, 0, 0, ""),
            (0, 1, 0, "2"),
            (0, 2, 0, ""),
            (0, 0, 3, "=SPARKLINE(A1:A3)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        b.formula_sparkline(0, 0, 3).unwrap().points,
        [[0., 0.], [1., 2.], [2., 0.]]
    );
}
