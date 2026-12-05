use safe_bash_rust::commands::spreadsheet::Spreadsheet;
// Apache POI behavior cases; see ../../office-package-rust/LICENSE.ApachePOI.

const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn mode_rejects_nonnumeric_scalars_but_ignores_area_members() {
    // FormulaEvalTestData_Copy.xlsx, EverythingTests G/H/K/M936 and the
    // authored expectations in row 937. Apache POI Mode.collectValues also
    // distinguishes scalar references from area members (mustBeNumber).
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "'1"),
            (0, 1, 0, "TRUE"),
            (0, 2, 0, "=\"\""),
            (0, 4, 0, "2"),
            (0, 5, 0, "2"),
        ],
        LIMIT,
    )
    .unwrap();
    for (formula, expected) in [
        ("=MODE(1,1,2,3)", "1"),
        ("=MODE(1,1,\"1\")", "#VALUE!"),
        ("=MODE(1,1,TRUE)", "#VALUE!"),
        ("=MODE(1,1,\"\")", "#VALUE!"),
        ("=MODE(1,1,A1)", "#VALUE!"),
        ("=MODE(1,1,A2)", "#VALUE!"),
        ("=MODE(1,1,A3)", "#VALUE!"),
        ("=MODE(1,1,A4)", "#VALUE!"),
        ("=MODE(1,1,A1:A1)", "1"),
        ("=MODE(1,1,A4:A4)", "1"),
        ("=MODE(A1:A6)", "2"),
        ("=MODE(A:A)", "2"),
        ("=MODE({\"1\",TRUE,2,2})", "2"),
        ("=MODE(A5,A6,3)", "2"),
        ("=MODE(\"1\",1,#DIV/0!,2,3)", "#VALUE!"),
        ("=MODE(#DIV/0!,\"1\",1,2,3)", "#DIV/0!"),
        ("=MODE(A4,#N/A)", "#VALUE!"),
        ("=MODE(A4:A4,#N/A)", "#N/A"),
        ("=MODE({\"1\",#DIV/0!},1,1)", "#DIV/0!"),
        // The shared collector must retain other functions' scalar rules.
        ("=MEDIAN(1,TRUE,\"3\")", "1"),
        ("=MEDIAN(A1:A6)", "2"),
        ("=MEDIAN(A1,1,3)", "2"),
        ("=MODE.SNGL(1,1,TRUE)", "1"),
        ("=MODE.MULT(1,1,\"1\")", "1"),
    ] {
        book.edit(&[(0, 0, 3, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 3, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn formula_translation_preserves_explicit_single_cell_areas() {
    let sheets = vec!["Sheet1".to_owned(), "Sheet2".to_owned()];
    for (formula, expected) in [
        ("SUM(A1:A1)", "SUM(A1:A1)"),
        ("SUM($A$1:$A$1)", "SUM($A$1:$A$1)"),
        ("SUM(Sheet1:Sheet2!A1)", "SUM(Sheet1:Sheet2!A1)"),
        ("SUM(Sheet1:Sheet2!A1:A1)", "SUM(Sheet1:Sheet2!A1:A1)"),
        ("SUM(Sheet1!A1:A0)", "SUM(Sheet1!A1)"),
    ] {
        assert_eq!(
            Spreadsheet::translate_formula(formula, &sheets, 0, (0, 0), &mut { LIMIT }).unwrap(),
            expected
        );
    }
}

#[test]
fn mode_tracks_scalar_and_area_dependencies_after_save_and_export() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "'2"),
            (0, 0, 2, "=MODE(A1,2,2)"),
            (0, 1, 2, "=MODE(A1:A1,2,2)"),
            (0, 2, 2, "=IFERROR(C1,17)"),
        ],
        LIMIT,
    )
    .unwrap();
    let bytes = book.export_xlsx(LIMIT).unwrap();
    for (stage, mut book) in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap(),
        book,
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "#VALUE!");
        assert_eq!(
            book.display(0, 1, 2, LIMIT).unwrap(),
            "2",
            "stage {stage}: {}",
            book.input(0, 1, 2)
        );
        assert_eq!(book.display(0, 2, 2, LIMIT).unwrap(), "17");
        book.edit(&[(0, 0, 0, "2")], LIMIT).unwrap();
        for r in 0..3 {
            assert_eq!(book.display(0, r, 2, LIMIT).unwrap(), "2");
        }
        book.edit(&[(0, 0, 0, "")], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "#VALUE!");
        assert_eq!(
            book.display(0, 1, 2, LIMIT).unwrap(),
            "2",
            "stage {stage}: {}",
            book.input(0, 1, 2)
        );
        assert_eq!(book.display(0, 2, 2, LIMIT).unwrap(), "17");
    }
}
