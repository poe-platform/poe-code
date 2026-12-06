use super::{map_grid_references, move_formula_references, parse_cell_ranges};

const LIMIT: usize = 1024 * 1024;
fn sheets() -> Vec<String> {
    ["Data", "Other", "Q1's plan"]
        .into_iter()
        .map(str::to_owned)
        .collect()
}
fn moved(
    formula: &str,
    scope: (usize, usize),
    from: (usize, [usize; 4]),
    to: (usize, [usize; 2]),
) -> String {
    move_formula_references(formula, &sheets(), scope, from, to, &mut { LIMIT }).unwrap()
}

#[test]
fn absolute_mixed_and_reversed_references_follow_the_moved_cells() {
    assert_eq!(
        moved(
            "A1+$B$2+B$1+$A2+SUM(B2:A1)",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (0, [3, 3])
        ),
        "D4+$E$5+E$4+$D5+SUM(E5:D4)"
    );
    assert_eq!(
        moved(
            "Data!A1+Other!A1+'Q1''s plan'!A1",
            (1, 1),
            (0, [0, 0, 1, 1]),
            (0, [3, 3])
        ),
        "Data!D4+Other!A1+'Q1''s plan'!A1"
    );
}

#[test]
fn destination_bindings_are_invalidated_and_source_wins_on_overlap() {
    assert_eq!(
        moved(
            "A1+B1+C1+SUM(A1:C1)",
            (0, 0),
            (0, [0, 0, 0, 1]),
            (0, [0, 1])
        ),
        "B1+C1+#REF!+SUM(A1:C1)"
    );
    assert_eq!(
        moved(
            "SUM(D4:E5)+SUM(C4:E5)+SUM(A1:C2)",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (0, [3, 3])
        ),
        "SUM(#REF!)+SUM(C4:E5)+SUM(A1:C2)"
    );
}

#[test]
fn references_across_sheets_follow_the_destination_with_correct_quoting() {
    assert_eq!(
        moved("A1+Data!$B$2+C1", (0, 0), (0, [0, 0, 1, 1]), (2, [3, 3])),
        "'Q1''s plan'!D4+'Q1''s plan'!$E$5+C1"
    );
    assert_eq!(
        moved("Data!A1+Other!A1", (2, 2), (0, [0, 0, 1, 1]), (1, [3, 3])),
        "Other!D4+Other!A1"
    );
}

#[test]
fn moved_formula_keeps_its_original_reference_scope() {
    assert_eq!(
        moved(
            "A1+C1+Data!$B$2+Other!F8",
            (0, 1),
            (0, [0, 0, 1, 1]),
            (1, [3, 3])
        ),
        "D4+Data!C1+Other!$E$5+Other!F8"
    );
    assert_eq!(
        moved(
            "SUM(A:A)+SUM($1:2)+SUM(Other!B:B)",
            (0, 1),
            (0, [0, 0, 1, 1]),
            (1, [3, 3])
        ),
        "SUM(Data!A:A)+SUM(Data!$1:2)+SUM(Other!B:B)"
    );
    assert_eq!(
        moved("C1", (2, 0), (2, [0, 0, 1, 1]), (0, [3, 3])),
        "'Q1''s plan'!C1"
    );
}

#[test]
fn whole_axis_references_keep_their_shape_and_absolute_flags() {
    assert_eq!(
        moved(
            "SUM($A:B)+SUM(C:D)+SUM(A:C)",
            (0, 0),
            (0, [0, 0, 1_048_575, 1]),
            (0, [0, 2])
        ),
        "SUM($C:D)+SUM(#REF!)+SUM(A:C)"
    );
    assert_eq!(
        moved(
            "SUM($1:2)+SUM(3:4)+SUM(1:3)",
            (0, 0),
            (0, [0, 0, 1, 16_383]),
            (0, [2, 0])
        ),
        "SUM($3:4)+SUM(#REF!)+SUM(1:3)"
    );
    assert_eq!(
        moved("SUM(A:A)", (0, 0), (0, [0, 0, 1_048_575, 0]), (1, [0, 2])),
        "SUM(Other!C:C)"
    );
}

#[test]
fn text_structured_external_and_unresolved_references_remain_literal() {
    let formula =
        "\"A1\"&Orders[A1]&[Book.xlsx]Data!A1+'[Book.xlsx]Data'!A1+'Missing sheet'!A1+Other!Z99+a9";
    assert_eq!(
        moved(formula, (0, 0), (0, [0, 0, 1, 1]), (0, [3, 3])),
        formula
    );
    assert_eq!(
        moved(
            "'Missing'!A1:Other!B2+Data!A1",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (0, [3, 3])
        ),
        "'Missing'!A1:Other!B2+Data!D4"
    );
}

// Adapted from LibreOffice testTokenArrayRefUpdateMove and extended with
// intersecting moves: core d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a,
// sc/qa/unit/ucalc_formula.cxx and ScTokenArray::AdjustReferenceOnMove
// in sc/source/core/tool/token.cxx (MPL-2.0).
#[test]
fn three_dimensional_ranges_keep_coordinates_when_one_member_sheet_moves() {
    for formula in ["B1*C1", "SUM(B1:C1)", "Data!B1", "SUM(Data:Other!B1)"] {
        assert_eq!(
            moved(formula, (0, 0), (0, [2, 2, 2, 2]), (1, [2, 2])),
            formula
        );
    }
    for formula in [
        "SUM(Data:Other!A1:B2)",
        "SUM(Other:Data!D4:E5)",
        "SUM(Data:Other!A1)",
        "SUM('Data:Q1''s plan'!$B$2:$A1)",
        "SUM('Q1''s plan:Data'!D4:E5)",
        "SUM(Data:Other!A10:B11)",
    ] {
        for from_sheet in 0..3 {
            for to_sheet in 0..3 {
                for scope in [(0, 0), (from_sheet, to_sheet)] {
                    assert_eq!(
                        moved(
                            formula,
                            scope,
                            (from_sheet, [0, 0, 1, 1]),
                            (to_sheet, [3, 3])
                        ),
                        formula,
                        "{formula}: {from_sheet} -> {to_sheet}, scope {scope:?}"
                    );
                }
            }
        }
    }
    assert_eq!(
        moved(
            "SUM(Data:Other!A1:B2)+SUM(Other:Data!D4:E5)+A1+C1+Other!D4",
            (0, 1),
            (0, [0, 0, 1, 1]),
            (1, [3, 3])
        ),
        "SUM(Data:Other!A1:B2)+SUM(Other:Data!D4:E5)+D4+Data!C1+#REF!"
    );
}

#[test]
fn repeated_sheet_endpoints_still_follow_single_sheet_moves() {
    assert_eq!(
        moved(
            "SUM(Data:Data!A1:B2)",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (1, [3, 3])
        ),
        "SUM(Other!D4:E5)"
    );
    assert_eq!(
        moved(
            "SUM(Other:Other!D4:E5)",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (1, [3, 3])
        ),
        "SUM(#REF!)"
    );
}

#[test]
fn noop_and_old_grid_mapping_preserve_exact_spelling() {
    let source = "sum(a1 : $B$2)+'Data'!c3+SUM($a:$b)";
    assert_eq!(
        moved(source, (0, 0), (0, [0, 0, 1, 1]), (0, [0, 0])),
        source
    );
    assert_eq!(
        map_grid_references(source, &sheets(), 0, &mut { LIMIT }, |reference, _| Ok(
            Some(reference.area)
        ))
        .unwrap(),
        source
    );
}

#[test]
fn invalid_bounds_scopes_and_work_budgets_return_errors() {
    for (scope, from, to) in [
        ((3, 0), (0, [0, 0, 0, 0]), (1, [0, 0])),
        ((0, 3), (0, [0, 0, 0, 0]), (1, [0, 0])),
        ((0, 0), (3, [0, 0, 0, 0]), (1, [0, 0])),
        ((0, 0), (0, [1, 0, 0, 0]), (1, [0, 0])),
        ((0, 0), (0, [0, 0, 1, 1]), (1, [1_048_575, 0])),
        ((0, 0), (0, [0, 0, 1, 1]), (1, [0, 16_383])),
        ((0, 0), (0, [0, 0, 0, 0]), (1, [usize::MAX, 0])),
    ] {
        assert!(move_formula_references("A1", &sheets(), scope, from, to, &mut { LIMIT }).is_err());
    }
    assert!(
        move_formula_references(
            "A1+B2",
            &sheets(),
            (0, 0),
            (0, [0, 0, 1, 1]),
            (1, [2, 2]),
            &mut 1
        )
        .is_err()
    );
}

#[test]
fn every_cell_binding_in_small_overlapping_moves_matches_the_original_identity() {
    for source_row in 0..4 {
        for source_column in 0..4 {
            for row in 0..4 {
                for column in 0..4 {
                    for r in 0..6 {
                        for c in 0..6 {
                            let address = format!("{}{}", (b'A' + c as u8) as char, r + 1);
                            let expected = if (source_row..source_row + 2).contains(&r)
                                && (source_column..source_column + 2).contains(&c)
                            {
                                format!(
                                    "{}{}",
                                    (b'A' + (c + column - source_column) as u8) as char,
                                    r + row - source_row + 1
                                )
                            } else if (row..row + 2).contains(&r)
                                && (column..column + 2).contains(&c)
                            {
                                "#REF!".into()
                            } else {
                                address.clone()
                            };
                            assert_eq!(
                                moved(
                                    &address,
                                    (0, 0),
                                    (
                                        0,
                                        [
                                            source_row,
                                            source_column,
                                            source_row + 1,
                                            source_column + 1
                                        ]
                                    ),
                                    (0, [row, column])
                                ),
                                expected
                            );
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn three_dimensional_whole_axes_are_never_mistaken_for_single_sheet_references() {
    for formula in [
        "SUM(Data:Other!A:A)",
        "SUM('Data:Other'!$A:$B)",
        "SUM(Other:Data!1:2)",
    ] {
        assert_eq!(
            moved(formula, (0, 1), (0, [5, 5, 6, 6]), (1, [8, 8])),
            formula
        );
    }
    for (formula, area, to) in [
        ("SUM(Data:Other!A:B)", [0, 0, 1_048_575, 1], [0, 2]),
        ("SUM('Data:Other'!$A:$B)", [0, 0, 1_048_575, 1], [0, 2]),
        ("SUM(Other:Data!1:2)", [0, 0, 1, 16_383], [2, 0]),
    ] {
        assert_eq!(moved(formula, (0, 1), (0, area), (1, to)), formula);
    }
    for formula in [
        "SUM(Missing:Other!A:A)",
        "SUM(Data:Missing!A:A)",
        "SUM('Missing:Other'!A:A)",
    ] {
        assert_eq!(
            moved(formula, (0, 0), (1, [0, 0, 1_048_575, 0]), (0, [0, 2])),
            formula
        );
    }
}

#[test]
fn moving_to_identical_coordinates_on_another_sheet_still_changes_bindings() {
    assert_eq!(
        moved(
            "A1+Other!A1+SUM(A1:B2)",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (1, [0, 0])
        ),
        "Other!A1+#REF!+SUM(Other!A1:B2)"
    );
    assert_eq!(
        moved("A1+Other!A1+C1", (0, 1), (0, [0, 0, 1, 1]), (1, [0, 0])),
        "A1+#REF!+Data!C1"
    );
    assert_eq!(
        moved(
            "SUM('Other:Q1''s plan'!A:A)",
            (0, 0),
            (0, [0, 0, 1_048_575, 0]),
            (0, [0, 2])
        ),
        "SUM('Other:Q1''s plan'!A:A)"
    );
}

#[test]
fn unknown_sheet_spans_keep_both_endpoints_opaque() {
    for formula in [
        "SUM(Missing:Other!A1:B2)",
        "SUM(Data:Missing!A1:B2)",
        "SUM('Missing:Other'!A1:B2)",
        "SUM('Missing:Q1''s plan'!A1:B2)",
    ] {
        assert_eq!(
            moved(formula, (0, 0), (1, [0, 0, 1, 1]), (0, [3, 3])),
            formula
        );
    }
}

#[test]
fn last_sheet_cells_can_move_back_to_the_origin_without_wrapping() {
    assert_eq!(
        moved(
            "$XFD$1048576+SUM(XFC1048575:XFD1048576)",
            (0, 0),
            (0, [1_048_574, 16_382, 1_048_575, 16_383]),
            (0, [0, 0])
        ),
        "$B$2+SUM(A1:B2)"
    );
    for area in [[0, 0, 1_048_576, 0], [0, 0, 0, 16_384]] {
        assert!(
            move_formula_references("A1", &sheets(), (0, 0), (0, area), (0, [0, 0]), &mut {
                LIMIT
            })
            .is_err()
        );
    }
}

#[test]
fn a_moved_formula_keeps_partial_ranges_on_the_source_sheet() {
    assert_eq!(
        moved(
            "=SUM(A1:C3)+Data!Rate+Orders[@Amount]",
            (0, 1),
            (0, [0, 0, 1, 1]),
            (1, [4, 4])
        ),
        "=SUM(Data!A1:C3)+Data!Rate+Orders[@Amount]"
    );
    assert_eq!(
        moved(
            "SUM($B:A)+SUM($2:1)",
            (0, 0),
            (0, [0, 0, 1_048_575, 1]),
            (0, [0, 2])
        ),
        "SUM($D:C)+SUM($2:1)"
    );
}

#[test]
fn existing_literal_range_inputs_keep_their_single_sheet_rules() {
    assert_eq!(
        parse_cell_ranges("Data!B2:C3, A:A, $2:$3", &sheets(), 0, LIMIT).unwrap(),
        [[1, 1, 2, 2], [0, 0, 1_048_575, 0], [1, 0, 2, 16_383]]
    );
    for source in [
        "Other!A:A",
        "Data:Other!A:A",
        "'Data:Other'!1:2",
        "Missing!A:A",
    ] {
        assert!(
            parse_cell_ranges(source, &sheets(), 0, LIMIT).is_err(),
            "{source}"
        );
    }
}

#[test]
fn spill_operators_and_indirect_text_keep_their_formula_meaning() {
    assert_eq!(
        moved(
            "SUM(A1#)+@B2+INDIRECT(\"A1\")",
            (0, 0),
            (0, [0, 0, 1, 1]),
            (1, [3, 3])
        ),
        "SUM(Other!D4#)+@Other!E5+INDIRECT(\"A1\")"
    );
}

#[test]
fn axis_permutations_keep_multisheet_rectangles_fixed() {
    // LibreOffice token.cxx MoveReferenceRowReorder/MoveReferenceColReorder,
    // d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a (MPL-2.0).
    // A permutation on one sheet cannot move an entire multisheet reference.
    for columns in [false, true] {
        for sheet in 0..3 {
            for (start, count, to) in [(2, 1, 8), (6, 2, 1), (0, 2, 5), (2, 3, 10)] {
                for formula in [
                    "SUM(Data:'Q1''s plan'!$C$3:E5)",
                    "SUM('Q1''s plan':Data!E5:$C$3)",
                    "SUM(Data:Other!C3)",
                    "SUM(Data:Other!$3:5)",
                    "SUM(Data:Other!$C:E)",
                ] {
                    let edit = super::AxisMove {sheet, columns, start, count, to};
                    assert_eq!(super::move_axis_formula_references(formula, &sheets(), 0, edit, &mut {LIMIT}).unwrap(), formula);
                }
            }
        }
    }
}

#[test]
fn axis_permutations_follow_single_sheet_cells_and_keep_absolute_markers() {
    for (columns, formula, expected) in [
        (false, "Data!$C$3+Other!C3+SUM(Data!C3:E5)", "Data!$C$8+Other!C3+SUM(Data!C3:E4)"),
        (true, "Data!$C$3+Other!C3+SUM(Data!C3:E5)", "Data!$H$3+Other!C3+SUM(Data!C3:D5)"),
        (false, "SUM(Data!$3:5)+SUM(Data!$C:E)", "SUM(Data!$3:4)+SUM(Data!$C:E)"),
        (true, "SUM(Data!$3:5)+SUM(Data!$C:E)", "SUM(Data!$3:5)+SUM(Data!$C:D)"),
        (false, "SUM(Data!E5:C3)", "SUM(Data!E4:C3)"),
        (true, "SUM(Data!E5:C3)", "SUM(Data!D5:C3)"),
    ] {
        let edit = super::AxisMove {sheet:0, columns, start:2, count:1, to:8};
        assert_eq!(super::move_axis_formula_references(formula, &sheets(), 0, edit, &mut {LIMIT}).unwrap(), expected);
    }
}

#[test]
fn axis_permutation_limits_and_noop_boundaries() {
    for columns in [false, true] {
        let maximum = if columns {16_384} else {1_048_576};
        for (sheet, start, count, to) in [(3, 0, 1, 5), (0, 0, 0, 5), (0, maximum, 1, 0), (0, 0, usize::MAX, 5), (0, 0, 1, maximum+1)] {
            let edit = super::AxisMove {sheet, columns, start, count, to};
            assert!(super::move_axis_formula_references("C3", &sheets(), 0, edit, &mut {LIMIT}).is_err());
        }
        for to in 2..=5 {
            let edit = super::AxisMove {sheet:0, columns, start:2, count:3, to};
            assert_eq!(super::move_axis_formula_references("C3", &sheets(), 0, edit, &mut {LIMIT}).unwrap(), "C3");
        }
        let edit = super::AxisMove {sheet:0, columns, start:2, count:1, to:maximum};
        assert!(super::move_axis_formula_references("SUM(Data:Other!C3:E5)", &sheets(), 0, edit, &mut 0).is_err());
    }
}
