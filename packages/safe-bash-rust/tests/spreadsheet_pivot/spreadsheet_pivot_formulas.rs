//! Unmodified LibreOffice abf91474804c sc/qa/unit/data/xlsx/pivot-table
//! calcfields.xlsx, onlycalcfields.xlsx and groupwithcalcfields.xlsx (MPL-2.0).
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn original_libreoffice_calculated_fields_use_group_sums_and_recalculate_after_edits() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.options.pivots.len(), 1);
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, expected) in [
            (2, ["480", "30", "0"]),
            (3, ["640", "42", "0"]),
            (4, ["1160", "60", "0"]),
            (5, ["2280", "132", "0"]),
        ] {
            for (column, expected) in (3..6).zip(expected) {
                assert_eq!(
                    saved.display(1, row, column, LIMIT).unwrap(),
                    expected,
                    "row {row} col {column}"
                );
            }
        }
    }
    book.edit(&[(0, 6, 10, "2")], LIMIT).unwrap();
    assert_eq!(book.display(1, 2, 3, LIMIT).unwrap(), "500");
    assert_eq!(book.display(1, 2, 4, LIMIT).unwrap(), "31");
}

#[test]
fn original_calculated_dependencies_use_hidden_sums_and_recompute_the_grand_total() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.options.pivots.len(), 1);
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, a, b) in [
            (4, "144", "288"),
            (5, "320", "640"),
            (6, "116", "232"),
            (7, "2052", "4104"),
        ] {
            assert_eq!(saved.display(1, row, 1, LIMIT).unwrap(), a);
            assert_eq!(saved.display(1, row, 2, LIMIT).unwrap(), b);
        }
    }
}

#[test]
fn original_manual_groups_and_calculated_fields_share_the_derived_cache_namespace() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-grouped-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.options.pivots.len(), 1);
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, value) in [(4, "3402"), (5, "19440"), (6, "39123")] {
            assert_eq!(saved.display(0, row, 4, LIMIT).unwrap(), value);
        }
    }
}

#[test]
fn libreoffice_hidden_dependencies_and_visible_counts_do_not_change_formula_sums() {
    // pivottable_filters_test.cxx testCalcFieldSingleDataDimXLSX and
    // testCalcFieldDiffAggregationXLSX: retain the upstream numeric assertions.
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-hidden-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    for (row, expected) in [(3, "8976"), (4, "9936"), (5, "37408"), (6, "168168")] {
        assert_eq!(book.display(0, row, 1, LIMIT).unwrap(), expected);
    }
    let book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-calculated-aggregates.xlsx"),
        LIMIT,
    )
    .unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        for (row, sum, count, formula) in [
            (2, "78", "3", "156"),
            (3, "87", "3", "174"),
            (4, "165", "6", "330"),
        ] {
            assert_eq!(saved.display(1, row, 1, LIMIT).unwrap(), sum);
            assert_eq!(saved.display(2, row, 1, LIMIT).unwrap(), count);
            for sheet in [1, 2] {
                assert_eq!(saved.display(sheet, row, 2, LIMIT).unwrap(), formula);
            }
        }
    }
}

#[test]
fn stale_excel_cache_names_follow_bound_source_fields_when_exported() {
    // LibreOffice testCalcFieldNameErrorXLSX / tdf#78486. The cache says Werte2,
    // while the source header is Werte; retain the cache field identity.
    let input = include_bytes!("../fixtures/libreoffice-pivot-calculated-missing.xlsx");
    let mut book = Spreadsheet::import_xlsx(input, LIMIT).unwrap();
    // An untouched download preserves Excel's original package and formulas.
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), input);
    // Exercise the writer after an unrelated edit, without repairing the header.
    book.edit(&[(1, 0, 0, "Edited")], LIMIT).unwrap();
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    let field = &saved
        .options
        .pivots
        .values()
        .next()
        .unwrap()
        .calculated_fields[0];
    assert_eq!(field.formula, "IF('Werte' >0,'Werte',0)");
}

#[test]
fn calculated_bindings_follow_source_renames_insertions_and_deletion() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.edit(&[(0, 5, 10, "O'Brien")], LIMIT).unwrap();
    assert_eq!(book.display(1, 2, 3, LIMIT).unwrap(), "480");
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(saved.display(1, 2, 3, LIMIT).unwrap(), "480");
    assert!(
        saved
            .options
            .pivots
            .values()
            .next()
            .unwrap()
            .calculated_fields[0]
            .formula
            .contains("'O''Brien'")
    );
    book.edit_axis(0, true, 11, 1, LIMIT).unwrap();
    book.edit(&[(0, 5, 11, "Peer"), (0, 6, 11, "999")], LIMIT)
        .unwrap();
    assert_eq!(book.display(1, 2, 3, LIMIT).unwrap(), "480");
    assert_eq!(book.display(1, 2, 4, LIMIT).unwrap(), "30");
    book.edit_axis(0, true, 10, -1, LIMIT).unwrap();
    let pivot = book.options.pivots.values().next().unwrap();
    assert_eq!(
        pivot.calculated_fields[0]
            .bindings
            .values()
            .copied()
            .collect::<Vec<_>>(),
        vec![None]
    );
    assert_eq!(book.display(1, 2, 2, LIMIT).unwrap(), "#REF!");
    let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(saved.display(1, 2, 2, LIMIT).unwrap(), "#REF!");
}

#[test]
fn formula_ast_keeps_strings_functions_quoted_names_and_errors_distinct() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedField;
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut pivot = book.options.pivots[&id].clone();
    book.edit(&[(0, 5, 10, "SUM"), (0, 5, 11, "O'Brien")], LIMIT)
        .unwrap();
    let fields = vec![
        (0, "Name".into()),
        (1, "SUM".into()),
        (2, "O'Brien".into()),
        (16384, "Field1".into()),
        (16385, "Field2".into()),
    ];
    pivot.calculated_fields[0] = PivotCalculatedField::new(
        16384,
        "Field1".into(),
        "IF(\"SUM\"=\"SUM\",SUM(SUM,'O''Brien'),0)".into(),
        &fields,
        &mut LIMIT.clone(),
    )
    .unwrap();
    pivot.calculated_fields[1] = PivotCalculatedField::new(
        16385,
        "Field2".into(),
        "IF(FALSE,Missing,Field1*2)".into(),
        &fields,
        &mut LIMIT.clone(),
    )
    .unwrap();
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.display(1, 4, 1, LIMIT).unwrap(), "30");
        assert_eq!(saved.display(1, 4, 2, LIMIT).unwrap(), "60");
    }
}

#[test]
fn ratio_totals_recalculate_and_division_errors_propagate_or_can_be_caught() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedField;
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut pivot = book.options.pivots[&id].clone();
    let fields = vec![
        (0, "Name".into()),
        (1, "A".into()),
        (2, "B".into()),
        (16384, "Field1".into()),
        (16385, "Field2".into()),
    ];
    pivot.calculated_fields[0] = PivotCalculatedField::new(
        16384,
        "Field1".into(),
        "A/B".into(),
        &fields,
        &mut LIMIT.clone(),
    )
    .unwrap();
    pivot.calculated_fields[1] = PivotCalculatedField::new(
        16385,
        "Field2".into(),
        "IFERROR(Field1,99)".into(),
        &fields,
        &mut LIMIT.clone(),
    )
    .unwrap();
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    for (row, expected) in [(4, 4.), (5, 3.2), (6, 29.), (7, 114. / 18.)] {
        let value = book
            .display(1, row, 1, LIMIT)
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!((value - expected).abs() < 1e-10);
    }
    let edits = (6..24).map(|row| (0, row, 11, "0")).collect::<Vec<_>>();
    book.edit(&edits, LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.display(1, 4, 1, LIMIT).unwrap(), "#DIV/0!");
        assert_eq!(saved.display(1, 4, 2, LIMIT).unwrap(), "99");
    }
}

#[test]
fn circular_dependencies_and_work_limits_do_not_overflow_or_mutate_the_workbook() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedField;
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut pivot = book.options.pivots[&id].clone();
    let fields = vec![
        (0, "Name".into()),
        (1, "A".into()),
        (2, "B".into()),
        (16384, "Field1".into()),
        (16385, "Field2".into()),
    ];
    pivot.calculated_fields[0] = PivotCalculatedField::new(
        16384,
        "Field1".into(),
        "Field2".into(),
        &fields,
        &mut LIMIT.clone(),
    )
    .unwrap();
    pivot.calculated_fields[1] = PivotCalculatedField::new(
        16385,
        "Field2".into(),
        "Field1".into(),
        &fields,
        &mut LIMIT.clone(),
    )
    .unwrap();
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), "#REF!");
    assert_eq!(book.display(1, 4, 2, LIMIT).unwrap(), "#REF!");
    let before = book.to_json();
    for formula in ["SUM(", "INDIRECT(\"A1\")", "{1,2}", "A:B", "Sheet1!A1"] {
        assert!(
            PivotCalculatedField::new(
                16386,
                "Bad".into(),
                formula.into(),
                &fields,
                &mut LIMIT.clone()
            )
            .is_err(),
            "{formula}"
        );
    }
    assert!(
        PivotCalculatedField::new(16386, "Bad".into(), "A*2".into(), &fields, &mut 16).is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn hidden_dependencies_outside_a_shrinking_named_source_do_not_read_adjacent_cells() {
    use safe_bash_rust::commands::spreadsheet::{NamedExpression, PivotSource};
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut pivot = book.options.pivots[&id].clone();
    book.edit(&[(0, 0, 0, "3")], LIMIT).unwrap();
    book.set_named_expression(
        None,
        NamedExpression {
            name: "Source".into(),
            expression: "OFFSET(Sheet1!$J$6,0,0,19,Sheet1!$A$1)".into(),
            sheet: None,
            position: (0, 0, 0),
            openformula: None,
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    pivot.source_binding = Some(PivotSource::Name(book.options.names.len() - 1));
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), "144");
    book.edit(&[(0, 0, 0, "2")], LIMIT).unwrap();
    assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), "#REF!");
    let mut saved = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(saved.display(1, 4, 1, LIMIT).unwrap(), "#REF!");
    saved.edit(&[(0, 0, 0, "3")], LIMIT).unwrap();
    assert_eq!(saved.display(1, 4, 1, LIMIT).unwrap(), "144");
}

#[test]
fn calculated_value_filters_use_original_results_before_percentages() {
    use safe_bash_rust::commands::spreadsheet::{PivotCalculation, PivotFilter, PivotValueFilter};
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut pivot = book.options.pivots[&id].clone();
    pivot.filters = vec![PivotFilter {
        field: 0,
        selected: None,
        label: None,
        date: None,
        value: Some(PivotValueFilter {
            operator: "greaterThan".into(),
            measure: Some(0),
            value: 200.,
            second: None,
        }),
    }];
    pivot.values[0].calculation = Some(PivotCalculation {
        kind: "totalPercent".into(),
        base_field: None,
        base_item: None,
    });
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(saved.display(1, 4, 1, LIMIT).unwrap(), "1");
        assert_eq!(saved.display(1, 4, 2, LIMIT).unwrap(), "640");
        assert_eq!(saved.display(1, 5, 1, LIMIT).unwrap(), "1");
        assert_eq!(saved.display(1, 5, 2, LIMIT).unwrap(), "640");
    }
}

#[test]
fn field_names_and_lexical_bindings_survive_export_without_rewriting_function_names() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedField;
    for (name, formula, expected) in [
        ("A1", "A1*2", "48"),
        ("123", "'123' * 2", "48"),
        ("Été", "été*2", "48"),
        ("TRUE", "'TRUE' * 2", "48"),
        ("SUM", "LET(x, SUM, x*2)", "48"),
        ("SUM", "IFERROR(MISSING(SUM),77)", "77"),
        ("'SUM'", "'''SUM''' * 2", "48"),
    ] {
        let mut book = Spreadsheet::import_xlsx(
            include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
            LIMIT,
        )
        .unwrap();
        let id = book.options.pivots.keys().next().unwrap().clone();
        let mut pivot = book.options.pivots[&id].clone();
        book.edit(&[(0, 5, 10, &format!("'{name}"))], LIMIT)
            .unwrap();
        let fields = vec![
            (0, "Name".into()),
            (1, name.into()),
            (2, "B".into()),
            (16384, "Field1".into()),
            (16385, "Field2".into()),
        ];
        pivot.calculated_fields[0] = PivotCalculatedField::new(
            16384,
            "Field1".into(),
            formula.into(),
            &fields,
            &mut LIMIT.clone(),
        )
        .unwrap();
        book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
        assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), expected, "{formula}");
        let saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT)
            .unwrap_or_else(|e| panic!("{formula}: {e}"));
        assert_eq!(
            saved.display(1, 4, 1, LIMIT).unwrap(),
            expected,
            "export {formula}"
        );
    }
}

#[test]
fn calculated_field_json_preserves_bound_and_deleted_dependencies() {
    use safe_bash_rust::commands::spreadsheet::PivotCalculatedField;
    let mut formula = PivotCalculatedField::new(
        16384,
        "Profit".into(),
        "Revenue-Cost".into(),
        &[(0, "Revenue".into()), (1, "Cost".into())],
        &mut LIMIT.clone(),
    )
    .unwrap();
    formula.bindings.insert("COST".into(), None);
    let saved = PivotCalculatedField::from_json(&formula.to_json()).unwrap();
    assert_eq!(saved.formula, formula.formula);
    assert_eq!(saved.bindings, formula.bindings);
    assert_eq!(saved.field, 16384);
    assert_eq!(
        saved
            .exported_formula(
                &std::collections::BTreeMap::from([(0, "Net revenue".into())]),
                &mut LIMIT.clone()
            )
            .as_deref(),
        Some("'Net revenue'-#REF!")
    );
}

#[test]
fn calculated_fields_import_headers_from_named_dynamic_spills() {
    use safe_bash_rust::commands::spreadsheet::{NamedExpression, PivotSource};
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/libreoffice-pivot-only-calculated.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.edit(&[(0, 5, 13, "=J6:L24")], LIMIT).unwrap();
    book.set_named_expression(
        None,
        NamedExpression {
            name: "Source".into(),
            expression: "Sheet1!$N$6#".into(),
            sheet: None,
            position: (0, 0, 0),
            openformula: None,
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    let id = book.options.pivots.keys().next().unwrap().clone();
    let mut pivot = book.options.pivots[&id].clone();
    pivot.source = [5, 13, 23, 15];
    pivot.source_binding = Some(PivotSource::Name(book.options.names.len() - 1));
    book.set_pivot(&id, Some(pivot), LIMIT).unwrap();
    assert_eq!(book.display(1, 4, 1, LIMIT).unwrap(), "144");
    let mut saved = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(saved.display(1, 4, 1, LIMIT).unwrap(), "144");
    saved.edit(&[(0, 6, 10, "26")], LIMIT).unwrap();
    assert_ne!(saved.display(1, 4, 1, LIMIT).unwrap(), "144");
}
