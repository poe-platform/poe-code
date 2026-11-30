use super::*;
use crate::commands::spreadsheet::NamedExpression;

fn setup(values: &[&str], kind: &str) -> (Spreadsheet, SparklineGroup) {
    let mut book = Spreadsheet::new();
    let edits: Vec<_> = values
        .iter()
        .enumerate()
        .map(|(c, v)| (0, 0, c, *v))
        .collect();
    book.edit(&edits, 1_000_000).unwrap();
    let group = SparklineGroup {
        uid: None,
        attributes: [("type".into(), kind.into())].into(),
        colors: BTreeMap::new(),
        formula: None,
        sparklines: vec![Sparkline {
            row: 1,
            column: 0,
            formula: format!(
                "Sheet1!A1:{}1",
                crate::commands::structured::xlsx_idx_to_col_ref(values.len() - 1)
            ),
        }],
    };
    (book, group)
}
fn render(book: &Spreadsheet, group: &SparklineGroup) -> String {
    book.render_sparklines(0, group, &[(0, [100., 40.])], 1_000_000)
        .unwrap()
        .remove(0)
}
#[test]
fn line_and_columns_react_to_live_edits_without_mutating_the_book() {
    let (mut book, mut group) = setup(&["1", "2", "-2"], "line");
    let before = render(&book, &group);
    assert!(before.contains("<path"));
    book.edit(&[(0, 0, 1, "4")], 1_000_000).unwrap();
    assert_ne!(render(&book, &group), before);
    group.attributes.insert("type".into(), "column".into());
    assert_eq!(render(&book, &group).matches("<rect").count(), 3);
    assert!(book.cell(0, 1, 0).is_none());
}
// XlsxWriter test_sparkline10.py, commit 238e935a6980b648f7d7d09832f52e6b0565c2e8.
// BSD-2-Clause, John McNamara; see sparkline-NOTICE.md.
#[test]
fn xlsxwriter_highlights_follow_first_last_high_low_negative_priority() {
    let (book, mut group) = setup(&["-2", "2", "3", "-1", "0"], "line");
    for name in ["first", "last", "high", "low", "negative", "markers"] {
        group.attributes.insert(name.into(), "1".into());
    }
    for (key, color) in [
        ("colorSeries", "FFC00000"),
        ("colorNegative", "FFFF0000"),
        ("colorMarkers", "FFFFC000"),
        ("colorFirst", "FF00B050"),
        ("colorLast", "FF00B0F0"),
        ("colorHigh", "FFFFFF00"),
        ("colorLow", "FF92D050"),
    ] {
        group.colors.insert(key.into(), Some(color.into()));
    }
    let svg = render(&book, &group);
    for color in [
        "#C00000", "#FF0000", "#FFC000", "#00B050", "#00B0F0", "#FFFF00",
    ] {
        assert!(svg.contains(color), "{svg}");
    }
    assert!(!svg.contains("#92D050"));
    group.attributes.insert("rightToLeft".into(), "1".into());
    let rtl = render(&book, &group);
    assert_ne!(rtl, svg);
    assert!(rtl.contains("#00B050"));
}
#[test]
fn gaps_span_and_zero_have_distinct_paths() {
    let (book, mut group) = setup(&["1", "", "3"], "line");
    let gap = render(&book, &group);
    group
        .attributes
        .insert("displayEmptyCellsAs".into(), "span".into());
    let span = render(&book, &group);
    group
        .attributes
        .insert("displayEmptyCellsAs".into(), "zero".into());
    let zero = render(&book, &group);
    assert_ne!(gap, span);
    assert_ne!(span, zero);
    assert_ne!(gap, zero);
}
#[test]
fn flat_single_missing_and_extreme_series_never_emit_nonfinite_geometry() {
    for values in [
        vec!["7"],
        vec!["0", "0"],
        vec!["-2", "-2"],
        vec!["", "=NA()"],
        vec!["1e308", "-1e308"],
    ] {
        for kind in ["line", "column", "stacked"] {
            let (book, group) = setup(&values, kind);
            let svg = render(&book, &group);
            for invalid in ["NaN", "inf", "Infinity"] {
                assert!(!svg.contains(invalid), "{svg}");
            }
        }
    }
}
#[test]
fn budgets_and_invalid_requests_fail_without_changing_cells() {
    let (book, mut group) = setup(&["1", "2"], "line");
    assert!(
        book.render_sparklines(0, &group, &[(0, [100., 40.])], 1)
            .is_err()
    );
    assert!(
        book.render_sparklines(0, &group, &[(1, [100., 40.])], 1_000_000)
            .is_err()
    );
    assert!(
        book.render_sparklines(0, &group, &[(0, [f64::NAN, 40.])], 1_000_000)
            .is_err()
    );
    group.sparklines[0].formula = "A1:XFD1048576".into();
    assert!(
        book.render_sparklines(0, &group, &[(0, [100., 40.])], 1_000)
            .is_err()
    );
    assert_eq!(book.display(0, 0, 0, 100_000).unwrap(), "1");
}

#[test]
fn shared_bounds_include_members_outside_the_requested_view() {
    let (mut book, mut group) = setup(&["1", "2", "3"], "line");
    book.edit(
        &[(0, 1, 0, "10"), (0, 1, 1, "20"), (0, 1, 2, "30")],
        1_000_000,
    )
    .unwrap();
    group.sparklines.push(Sparkline {
        row: 2,
        column: 0,
        formula: "Sheet1!A2:C2".into(),
    });
    let individual = render(&book, &group);
    for axis in ["minAxisType", "maxAxisType"] {
        group.attributes.insert(axis.into(), "group".into());
    }
    let shared = render(&book, &group);
    assert_ne!(shared, individual);
    let both = book
        .render_sparklines(0, &group, &[(0, [100., 40.]), (1, [100., 40.])], 1_000_000)
        .unwrap();
    assert_eq!(both[0], shared);
    assert!(
        shared.contains("M3.000 37.000L50.000 35.828L97.000 34.655"),
        "{shared}"
    );
}
#[test]
fn hidden_columns_and_rows_are_omitted_unless_requested() {
    let (mut book, mut group) = setup(&["1", "100", "3"], "line");
    let all = render(&book, &group);
    book.sheets[0].columns.entry(1).or_default().hidden = true;
    let hidden = render(&book, &group);
    assert_ne!(all, hidden);
    assert!(hidden.contains("M3.000 37.000L97.000 3.000"), "{hidden}");
    group.attributes.insert("displayHidden".into(), "1".into());
    assert_eq!(all, render(&book, &group));
    book.sheets[0].rows.entry(0).or_default().hidden = true;
    group.attributes.remove("displayHidden");
    assert!(!render(&book, &group).contains("<path"));
}
#[test]
fn date_axes_use_dates_not_equal_spacing_and_keep_value_pairs_when_sorted() {
    let (mut book, mut group) = setup(&["1", "2", "3"], "line");
    book.edit(
        &[(0, 1, 0, "1"), (0, 1, 1, "2"), (0, 1, 2, "11")],
        1_000_000,
    )
    .unwrap();
    group.attributes.insert("dateAxis".into(), "1".into());
    group.formula = Some("Sheet1!A2:C2".into());
    let svg = render(&book, &group);
    assert!(
        svg.contains("M3.000 37.000L12.400 20.000L97.000 3.000"),
        "{svg}"
    );
    book.edit(&[(0, 1, 0, "11"), (0, 1, 2, "1")], 1_000_000)
        .unwrap();
    assert!(render(&book, &group).contains("M3.000 3.000L12.400 20.000L97.000 37.000"));
    group.formula = Some("Sheet1!A2:B2".into());
    assert!(
        book.render_sparklines(0, &group, &[(0, [100., 40.])], 1_000_000)
            .unwrap_err()
            .contains("length")
    );
}
#[test]
fn stacked_bars_use_signs_and_zero_has_no_bar() {
    let (book, group) = setup(&["-100", "1", "0", "20"], "stacked");
    let svg = render(&book, &group);
    assert_eq!(svg.matches("<rect").count(), 3);
    assert_eq!(svg.matches("height=\"17.000\"").count(), 3);
}
#[test]
fn malformed_attributes_and_colors_cannot_inject_svg() {
    let (book, mut group) = setup(&["1", "2"], "line");
    group
        .colors
        .insert("colorSeries".into(), Some("\" onload=\"alert(1)".into()));
    assert!(
        book.render_sparklines(0, &group, &[(0, [100., 40.])], 1_000_000)
            .is_err()
    );
    group.colors.clear();
    group.attributes.insert("lineWeight".into(), "NaN".into());
    assert!(
        book.render_sparklines(0, &group, &[(0, [100., 40.])], 1_000_000)
            .is_err()
    );
}

#[test]
fn custom_line_bounds_clip_segments_at_their_actual_intersections() {
    let (book, mut group) = setup(&["-10", "10"], "line");
    for (name, value) in [
        ("minAxisType", "custom"),
        ("maxAxisType", "custom"),
        ("manualMin", "-1"),
        ("manualMax", "1"),
    ] {
        group.attributes.insert(name.into(), value.into());
    }
    let svg = render(&book, &group);
    assert!(svg.contains("M45.300 37.000L54.700 3.000"), "{svg}");
}

#[test]
fn imported_group_identity_is_preserved_without_changing_rendering() {
    let (book, mut group) = setup(&["1", "2", "3"], "line");
    let before = render(&book, &group);
    group.uid = Some("{1C5C5DE0-3C09-4CB3-A3EC-9E763301EC82}".into());
    let copied = group.clone();
    assert_eq!(copied.uid, group.uid);
    assert_eq!(render(&book, &copied), before);
    for invalid in [String::new(), "x".repeat(257), "group\n1".into()] {
        group.uid = Some(invalid);
        assert!(
            book.render_sparklines(0, &group, &[(0, [100., 40.])], 1_000_000)
                .is_err()
        );
    }
}

#[test]
fn sparkline_group_json_keeps_identity_and_accepts_legacy_missing_ids() {
    let (_, mut group) = setup(&["1", "2"], "line");
    group.uid = Some("{1C5C5DE0-3C09-4CB3-A3EC-9E763301EC82}".into());
    let reopened = SparklineGroup::from_json(&group.to_json()).unwrap();
    assert!(reopened == group);
    let mut legacy = group.to_json();
    let mcp_protocol_rust::json::Value::Object(fields) = &mut legacy else {
        panic!()
    };
    fields.retain(|(key, _)| !key.iter().copied().eq("uid".encode_utf16()));
    assert_eq!(SparklineGroup::from_json(&legacy).unwrap().uid, None);
    group.uid = Some(String::new());
    assert!(SparklineGroup::from_json(&group.to_json()).is_err());
}

#[test]
fn clipboard_qualification_keeps_ranges_on_their_source_sheet() {
    let (book, _) = setup(&["1", "2"], "line");
    let mut work = 1_000_000;
    assert_eq!(
        book.qualify_formula("A1:$B$2", (0, 0, 0), &mut work)
            .unwrap(),
        "Sheet1!A1:$B$2"
    );
    assert_eq!(
        book.qualify_formula("SUM(A:A,1:3)", (0, 0, 0), &mut work)
            .unwrap(),
        "SUM(Sheet1!A:A,Sheet1!1:3)"
    );
    assert_eq!(
        book.qualify_formula("IFERROR(MissingName,\"A1\")", (0, 0, 0), &mut work)
            .unwrap(),
        "IFERROR(Sheet1!MissingName,\"A1\")"
    );
    assert_eq!(
        book.qualify_formula("#REF!", (0, 0, 0), &mut work).unwrap(),
        "#REF!"
    );
    assert!(book.qualify_formula("A1", (0, 0, 0), &mut 0).is_err());
}

#[test]
fn clipboard_qualification_preserves_named_scopes_and_lambda_locals() {
    let mut book = Spreadsheet::new();
    book.rename_sheet(0, "O'Brien Data", 1_000_000).unwrap();
    book.add_sheet("Other").unwrap();
    for (name, scope) in [
        ("Totals", None),
        ("LocalValues", Some(0)),
        ("Totals", Some(1)),
    ] {
        book.set_named_expression(
            None,
            NamedExpression {
                name: name.into(),
                sheet: scope,
                expression: "$A$1:$B$2".into(),
                openformula: None,
                position: (scope.unwrap_or(0), 0, 0),
                compiled: None,
            },
            1_000_000,
        )
        .unwrap();
    }
    for (source, expected) in [
        (
            "Totals+LocalValues",
            "[0]!Totals+'O''Brien Data'!LocalValues",
        ),
        (
            "LET(LocalValues,7,LocalValues+SUM(A1:B1))",
            "LET(LocalValues,7,LocalValues+SUM('O''Brien Data'!A1:B1))",
        ),
        (
            "LAMBDA(x,x+SUM(A1:B1))(1)",
            "LAMBDA(x,x+SUM('O''Brien Data'!A1:B1))(1)",
        ),
        ("'O''Brien Data'!A1", "'O''Brien Data'!A1"),
        ("Missing!A1", "Missing!A1"),
        ("[0]!Totals", "[0]!Totals"),
    ] {
        assert_eq!(
            book.qualify_formula(source, (0, 0, 0), &mut 1_000_000)
                .unwrap(),
            expected,
            "{source}"
        );
    }
}

#[test]
fn renaming_a_name_cannot_capture_an_unresolved_identifier() {
    let mut book = Spreadsheet::new();
    let mut name = NamedExpression {
        name: "Original".into(),
        sheet: None,
        expression: "7".into(),
        openformula: None,
        position: (0, 0, 0),
        compiled: None,
    };
    book.set_named_expression(None, name.clone(), 1_000_000)
        .unwrap();
    book.edit(&[(0, 0, 0, "=Original+Missing")], 1_000_000)
        .unwrap();
    let before = book.to_json();
    name.name = "Missing".into();
    assert!(
        book.set_named_expression(Some(0), name.clone(), 1_000_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
    name.name = "Renamed".into();
    book.set_named_expression(Some(0), name, 1_000_000).unwrap();
    assert_eq!(
        book.qualify_formula("Renamed+Missing", (0, 0, 0), &mut 1_000_000)
            .unwrap(),
        "[0]!Renamed+Sheet1!Missing"
    );
}
