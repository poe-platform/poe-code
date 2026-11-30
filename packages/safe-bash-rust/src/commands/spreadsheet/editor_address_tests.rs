// IronCalc f936620 address_areas.rs (MIT, LICENSE.IronCalc) and Univer
// 4767b3b lookup/address (Apache-2.0, LICENSE.Univer), plus editor regressions.
use super::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;

#[test]
fn address_excel_sheet_text_and_arguments() {
    let mut book = Spreadsheet::new();
    let mut failures = Vec::new();
    for (formula, expected) in [
        ("=ADDRESS(1,1,1,TRUE,\"Sheet1\")", "Sheet1!$A$1"),
        ("=ADDRESS(1,1,1,TRUE,\"My Sheet\")", "'My Sheet'!$A$1"),
        ("=ADDRESS(1,1,1,TRUE,\"O'Brien\")", "'O''Brien'!$A$1"),
        ("=ADDRESS(1,1,1,TRUE,\"\")", "!$A$1"),
        ("=ADDRESS(1,1,,,,)", "#ERROR!"),
        ("=ADDRESS(1,1,,,)", "$A$1"),
        ("=ADDRESS(1,1,1,TRUE,TRUE)", "TRUE!$A$1"),
        ("=ADDRESS(1,1,1,TRUE,12)", "'12'!$A$1"),
        ("=ADDRESS(1,1,5)", "#VALUE!"),
        ("=ADDRESS(0,1)", "#VALUE!"),
        ("=ADDRESS(1,16385)", "#VALUE!"),
        ("=ADDRESS(1048577,1)", "#VALUE!"),
        ("=ADDRESS(1048576,16384)", "$XFD$1048576"),
        ("=ADDRESS(23.4,34.7,2)", "AH$23"),
        ("=ADDRESS(1,1,1,\"bad\")", "#VALUE!"),
        ("=ADDRESS(1)", "#ERROR!"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        let actual = book.display(0, 0, 0, LIMIT).unwrap();
        if actual != expected {
            failures.push(format!("{formula}: {actual} != {expected}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn address_arrays_keep_sheet_types_and_element_errors() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (
                0,
                0,
                0,
                "=ADDRESS({1;2},{4,5},1,TRUE,{\"Sheet1\";\"O'Brien\"})",
            ),
            (0, 3, 0, "=ADDRESS({1;2;3},1,1,TRUE,{12;TRUE;\"\"})"),
            (0, 7, 0, "=ADDRESS({1;2},1,1,TRUE,{\"Sheet1\";#N/A})"),
        ],
        LIMIT,
    )
    .unwrap();
    for (r, c, expected) in [
        (0, 0, "Sheet1!$D$1"),
        (0, 1, "Sheet1!$E$1"),
        (1, 0, "'O''Brien'!$D$2"),
        (1, 1, "'O''Brien'!$E$2"),
        (3, 0, "'12'!$A$1"),
        (4, 0, "TRUE!$A$2"),
        (5, 0, "!$A$3"),
        (7, 0, "Sheet1!$A$1"),
        (8, 0, "#N/A"),
    ] {
        assert_eq!(book.display(0, r, c, LIMIT).unwrap(), expected, "{r},{c}");
    }
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 0, 0, "=ADDRESS(SEQUENCE(10000),1)")], 100_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn address_indirect_recalculate_across_sheets_and_roundtrips() {
    let mut book = Spreadsheet::new();
    book.add_sheet("O'Brien").unwrap();
    book.edit(
        &[
            (1, 1, 2, "42"),
            (0, 0, 0, "O'Brien"),
            (0, 0, 1, "=ADDRESS(2,3,1,TRUE,A1)"),
            (0, 0, 2, "=INDIRECT(B1)"),
            (0, 1, 1, "=INDIRECT(\"'O''Brien'!C2\")"),
            (0, 2, 1, "=INDIRECT(ADDRESS(2,3,1,FALSE,A1),FALSE)"),
        ],
        LIMIT,
    )
    .unwrap();
    for stage in 0..3 {
        for (r, c) in [(0, 2), (1, 1), (2, 1)] {
            assert_eq!(
                book.display(0, r, c, LIMIT).unwrap(),
                "42",
                "stage {stage} {r},{c}"
            );
        }
        if stage == 0 {
            book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        }
        if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
    book.edit(&[(1, 1, 2, "99")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "99");
}

#[test]
fn indirect_r1c1_whole_axes_inherit_the_source_sheet() {
    for (reference, expected) in [
        ("Orders!R1:R2", "150"),
        ("Orders!R2:R1", "150"),
        ("Orders!C1:C2", "150"),
        ("Orders!C2:C1", "150"),
        ("'Orders'!R1:R2", "150"),
        ("Orders!R[-4]:R[-3]", "150"),
        ("Orders!C[-3]:C[-2]", "150"),
        ("Orders!R1C1:R2C2", "150"),
        ("Orders!R1:R2C2", "#REF!"),
        ("Orders!R1C1:R2", "#REF!"),
        ("Orders!R1:Sheet1!R2", "850"),
        ("Orders!C1:Sheet1!C2", "850"),
        ("Orders!R1:Orders!R2", "150"),
        ("Orders!C1:Orders!C2", "150"),
        ("R1:R2", "700"),
        ("C1:C2", "700"),
        ("Missing!R1:R2", "#REF!"),
    ] {
        let mut book = Spreadsheet::new();
        book.add_sheet("Orders").unwrap();
        let formula = format!("=SUM(INDIRECT(\"{reference}\",FALSE))");
        book.edit(
            &[
                (1, 0, 0, "100"),
                (1, 1, 1, "50"),
                (0, 0, 1, "700"),
                (0, 4, 3, &formula),
                (0, 5, 3, "=SUM(Orders!A1:B2)"),
            ],
            LIMIT,
        )
        .unwrap();
        for stage in 0..2 {
            assert_eq!(
                book.display(0, 4, 3, LIMIT).unwrap(),
                expected,
                "{reference}, stage {stage}"
            );
            assert_eq!(book.display(0, 5, 3, LIMIT).unwrap(), "150");
            assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "700");
            if stage == 0 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}

#[test]
fn indirect_r1c1_whole_rows_save_correct_formula_caches() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/indirect-cross-sheet-whole-rows.xlsx"),
        LIMIT,
    )
    .unwrap();
    // Exercise the model writer rather than the unchanged-package fast path.
    book.source_package = None;
    let saved = book.export_xlsx(LIMIT).unwrap();
    let parts = crate::commands::structured::read_office_archive(&saved);
    let report = std::str::from_utf8(&parts["xl/worksheets/sheet2.xml"]).unwrap();
    assert_eq!(report.matches("<v>150</v>").count(), 2, "{report}");
    assert!(report.contains("<v>700</v>"), "{report}");
    let restored = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    for (row, expected) in [(0, "700"), (2, "150"), (3, "150")] {
        assert_eq!(restored.display(1, row, 1, LIMIT).unwrap(), expected);
    }
}

#[test]
fn indirect_r1c1_rejects_offsets_exceeding_sheet_dimensions() {
    let mut book = Spreadsheet::new();
    for reference in [
        "R[-1048576]C", "R[1048576]C", "RC[-16384]", "RC[16384]",
        "R[-1048576]", "C[16384]", "R1C1:R[1048576]C1",
        "R[-2147483648]C", "RC[2147483648]", "R1048577C1", "R1C16385",
    ] {
        let formula = format!("=INDIRECT(\"{reference}\",FALSE)");
        book.edit(&[(0, 1, 1, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "#REF!", "{formula}");
    }
}

#[test]
fn indirect_r1c1_edges_recalculate_and_survive_roundtrips() {
    let mut book = Spreadsheet::new();
    book.edit(&[
        (0, 0, 0, "42"),
        (0, 1_048_575, 16_383, "99"),
        (0, 0, 3, "R1C1"),
        (0, 1, 1, "=INDIRECT(D1,FALSE)"),
        (0, 2, 1, "=IFERROR(INDIRECT(D1,FALSE),\"Invalid reference\")"),
        (0, 3, 1, "=ISREF(INDIRECT(D1,FALSE))"),
        (0, 10, 1, "=TYPE(INDIRECT(D1,FALSE))"),
        (0, 11, 1, "=IFNA(INDIRECT(D1,FALSE),0)"),
        (0, 12, 1, "=ERROR.TYPE(INDIRECT(D1,FALSE))"),
        (0, 4, 1, "=INDIRECT(\"R1048576C16384\",FALSE)"),
        (0, 5, 1, "=SUM(INDIRECT(\"R[1048570]\",FALSE))"),
        (0, 6, 1, "=SUM(INDIRECT(\"C[16382]\",FALSE))"),
        (0, 8, 1, "=INDIRECT({\"R1C1\",\"RC[16384]\"},FALSE)"),
    ], LIMIT).unwrap();
    for mut copy in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (row, column, expected) in [
            (1, 1, "42"), (2, 1, "42"), (3, 1, "TRUE"),
            (4, 1, "99"), (5, 1, "99"), (6, 1, "99"),
            (8, 1, "42"), (8, 2, "#REF!"),
        ] {
            assert_eq!(copy.display(0, row, column, LIMIT).unwrap(), expected);
        }
        let before = copy.to_json();
        assert!(copy.edit(&[(0, 0, 3, "RC[16384]")], 1).is_err());
        assert_eq!(copy.to_json(), before);
        copy.edit(&[(0, 0, 3, "RC[16384]")], LIMIT).unwrap();
        for (row, expected) in [(1, "#REF!"), (2, "Invalid reference"), (3, "FALSE"), (10, "16"), (11, "#REF!"), (12, "4")] {
            assert_eq!(copy.display(0, row, 1, LIMIT).unwrap(), expected);
        }
        copy.edit(&[(0, 0, 3, "R1C1"), (0, 0, 0, "73")], LIMIT).unwrap();
        assert_eq!(copy.display(0, 1, 1, LIMIT).unwrap(), "73");
        assert_eq!(copy.display(0, 3, 1, LIMIT).unwrap(), "TRUE");
    }
}

#[test]
fn indirect_upstream_excel_offsets_keep_bounds_and_wrapping() {
    let book = Spreadsheet::import_xlsx(include_bytes!("fixtures/indirect.xlsx"), LIMIT).unwrap();
    for copy in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (sheet, row, column, expected) in [
            (3, 6, 7, "#REF!"), (3, 7, 7, "#REF!"), (3, 11, 9, "#REF!"),
            (2, 5, 5, "0"), (2, 7, 11, "0"), (3, 1, 4, "7"),
            (3, 2, 7, "41"), (3, 4, 7, "4"), (3, 5, 5, "42"),
            (3, 5, 6, "41"), (3, 1_048_575, 0, "2"),
            (8, 4, 4, "#REF!"), (8, 5, 11, "#REF!"),
        ] {
            assert_eq!(copy.display(sheet, row, column, LIMIT).unwrap(), expected, "{sheet}:{row},{column}");
        }
    }
}

#[test]
fn indirect_argument_errors_are_catchable() {
    let mut book = Spreadsheet::new();
    for formula in ["=INDIRECT()", "=INDIRECT(\"R1C1\",FALSE,1)"] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#ERROR!");
        let caught = format!("=IFERROR({},42)", &formula[1..]);
        book.edit(&[(0, 0, 0, &caught)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "42");
    }
}
