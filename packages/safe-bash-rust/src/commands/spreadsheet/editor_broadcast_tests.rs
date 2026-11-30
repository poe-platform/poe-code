// Ported from IronCalc test_arrays_and_errors.rs, operators_on_arrays_of_different_sizes
// and missing_elements_and_errors_in_operators, f93662006b8fb1c401dc870bbda26c5d60ac6037.
// MIT; LICENSE.IronCalc. Additional cases cover sparse evaluation and persistence.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn broadcast_ironcalc_unequal_arrays_keep_missing_positions_and_error_order() {
    for (formula, expected) in [
        ("=A1:C1+A1:B1", ["2", "4", "#N/A"]),
        ("=A1:B1*A1:C1", ["1", "4", "#N/A"]),
        ("=A1:C1&A1:B1", ["11", "22", "#N/A"]),
        ("=A1:C1=A1:B1", ["TRUE", "TRUE", "#N/A"]),
        ("=A1:B1<A1:C1", ["FALSE", "FALSE", "#N/A"]),
        ("=A1:C1^{1,2}", ["1", "4", "#N/A"]),
        ("={1,#DIV/0!,3}+{1,2}", ["2", "#DIV/0!", "#N/A"]),
        ("={1,2}+{1,#NUM!,3}", ["2", "#NUM!", "#N/A"]),
        ("={1,2}={1,#NUM!,3}", ["TRUE", "#NUM!", "#N/A"]),
        ("={1,2,#NUM!}+{1,2}", ["2", "4", "#NUM!"]),
        ("={1,2}+{1,2,#NUM!}", ["2", "4", "#N/A"]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 0, 1, "2"),
                (0, 0, 2, "3"),
                (0, 4, 0, formula),
            ],
            LIMIT,
        )
        .unwrap();
        for (c, want) in expected.iter().enumerate() {
            assert_eq!(
                book.display(0, 4, c, LIMIT).unwrap(),
                *want,
                "{formula}, column {c}"
            );
        }
        assert_eq!(book.display(0, 4, 3, LIMIT).unwrap(), "");
    }
}

#[test]
fn broadcast_two_axes_nested_expressions_and_excel_recalculation() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "={1,2;3,4}+{10,20,30;40,50,60;70,80,90}"),
            (0, 5, 0, "=IFERROR(({1;2}+{10;20;30})*2,-1)"),
            (0, 10, 0, "={1,2,3}+{1;4}"),
            (0, 15, 0, "=IFERROR({1;2}={1;2;3},FALSE)"),
        ],
        LIMIT,
    )
    .unwrap();
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let xlsx = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for mut restored in [book, json, xlsx] {
        for (r, c, want) in [
            (0, 0, "11"),
            (1, 1, "54"),
            (0, 2, "#N/A"),
            (2, 0, "#N/A"),
            (2, 2, "#N/A"),
            (5, 0, "22"),
            (6, 0, "44"),
            (7, 0, "-1"),
            (10, 2, "4"),
            (11, 2, "7"),
            (17, 0, "FALSE"),
        ] {
            assert_eq!(restored.display(0, r, c, LIMIT).unwrap(), want, "{r},{c}");
        }
        restored
            .edit(
                &[(0, 0, 0, "={1,2;3,4;5,6}+{10,20,30;40,50,60;70,80,90}")],
                LIMIT,
            )
            .unwrap();
        assert_eq!(restored.display(0, 2, 0, LIMIT).unwrap(), "75");
        assert_eq!(restored.display(0, 2, 2, LIMIT).unwrap(), "#N/A");
    }
}

#[test]
fn broadcast_sparse_filter_masks_agree_with_materialized_masks() {
    for (data, mask, want) in [
        ("{10;20;30}", "({1;2}={1;2;3})*0", "#N/A"),
        ("{10;20}", "({1;2}+{1;2;3})>3", "#VALUE!"),
        ("{10;20;30}", "({1;2}+{1;2;3})={1;4;6}", "#N/A"),
        ("{10;20;30}", "IFERROR(({1;2}+{1;2;3})>3,FALSE)", "20"),
    ] {
        for wrapped in [false, true] {
            let mask = if wrapped {
                format!("IF(TRUE,{mask})")
            } else {
                mask.to_string()
            };
            let formula = format!("=FILTER({data},{mask})");
            let mut book = Spreadsheet::new();
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), want, "{formula}");
        }
    }
}

#[test]
fn broadcast_coordinate_reductions_keep_missing_values_and_operand_order() {
    for aggregate in ["MIN", "MAX"] {
        for (coordinate, mask, coordinate_first, want) in [
            ("ROW(A1:A2)", "{1;2;#NUM!}", true, "#N/A"),
            ("ROW(A1:A2)", "{1;2;#NUM!}", false, "#NUM!"),
            ("ROW(A1:A3)", "{1;2}", true, "#N/A"),
            ("COLUMN(A1:B1)", "{1,2,3}", true, "#N/A"),
            ("ROW(A1:A3)", "{1;2}", false, "#N/A"),
        ] {
            for dense in [false, true] {
                let coordinate = if dense {
                    format!("IF(TRUE,{coordinate})")
                } else {
                    coordinate.into()
                };
                let expression = if coordinate_first {
                    format!("{coordinate}*{mask}")
                } else {
                    format!("{mask}*{coordinate}")
                };
                let formula = format!("={aggregate}({expression})");
                let mut book = Spreadsheet::new();
                book.edit(&[(0, 5, 0, &formula)], LIMIT).unwrap();
                assert_eq!(book.display(0, 5, 0, LIMIT).unwrap(), want, "{formula}");
            }
        }
    }
}

// IronCalc test_arrays_and_errors::power, extended across the shared
// mathematical argument path and to literal errors and transactional limits.
#[test]
fn broadcast_mathematical_errors_retain_array_shapes_and_element_order() {
    for function in ["POWER", "ATAN2", "QUOTIENT", "LOG", "MROUND"] {
        for (arguments, want) in [
            ("A1:C1,1/0", ["#DIV/0!", "#DIV/0!", "#DIV/0!"]),
            ("NA(),A1:C1", ["#N/A", "#N/A", "#N/A"]),
            ("{1,#NUM!,3},1/0", ["#DIV/0!", "#NUM!", "#DIV/0!"]),
            ("{1,2,3},#N/A", ["#N/A", "#N/A", "#N/A"]),
        ] {
            let formula = format!("={function}({arguments})");
            let mut book = Spreadsheet::new();
            book.edit(
                &[
                    (0, 0, 0, "1"),
                    (0, 0, 1, "2"),
                    (0, 0, 2, "3"),
                    (0, 4, 0, &formula),
                ],
                LIMIT,
            )
            .unwrap();
            for (column, want) in want.iter().enumerate() {
                assert_eq!(
                    book.display(0, 4, column, LIMIT).unwrap(),
                    *want,
                    "{formula}: {column}"
                );
            }
            assert_eq!(book.display(0, 4, 3, LIMIT).unwrap(), "");
        }
    }
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, "=LAMBDA(x,POWER(x,NA()))({1;2})")], LIMIT)
        .unwrap();
    let json = book.to_json();
    assert!(book.edit(&[(0, 5, 3, "=POWER(NA(),A:C)")], 20_000).is_err());
    assert_eq!(book.to_json(), json);
    let json = Spreadsheet::from_json(&json, LIMIT).unwrap();
    let xlsx = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for restored in [book, json, xlsx] {
        assert_eq!(restored.display(0, 0, 0, LIMIT).unwrap(), "#N/A");
        assert_eq!(restored.display(0, 1, 0, LIMIT).unwrap(), "#N/A");
        assert_eq!(restored.display(0, 2, 0, LIMIT).unwrap(), "");
    }
}
