// AND/OR/XOR cases adapted from IronCalc logical/and_or_xor_not.rs (MIT).
use super::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;

// Unchanged Excel workbook from IronCalc f93662006b8fb1c401dc870bbda26c5d60ac6037,
// xlsx/tests/calc_tests/LOGICAL/AND_OR_issue_1675.xlsx (MIT, LICENSE.IronCalc).
#[test]
fn logical_reducers_match_original_excel_late_error_caches() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/ironcalc-logical-late-errors.xlsx"),
        LIMIT,
    )
    .unwrap();
    // Force regenerated SpreadsheetML on export instead of returning the
    // original unmodified package, keeping every original formula intact.
    book.edit(&[(0, 0, 7, "edited")], LIMIT).unwrap();
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let excel = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for reopened in [&book, &json, &excel] {
        assert_eq!(reopened.display(0, 0, 1, LIMIT).unwrap(), "");
        assert_eq!(reopened.display(0, 1, 0, LIMIT).unwrap(), "#DIV/0!");
        for (row, expected) in [
            (1, "#DIV/0!"),
            (2, "#DIV/0!"),
            (3, "#DIV/0!"),
            (4, "#DIV/0!"),
            (5, "#DIV/0!"),
            (6, "#N/A"),
            (7, "#N/A"),
            (8, "#VALUE!"),
            (9, "#DIV/0!"),
            (10, "FALSE"),
            (11, "TRUE"),
            (12, "FALSE"),
        ] {
            assert_eq!(
                reopened.display(0, row, 5, LIMIT).unwrap(),
                expected,
                "F{}",
                row + 1
            );
            if row >= 10 {
                assert!(matches!(
                    reopened.cell(0, row, 5).unwrap().value,
                    Some(super::model::Value::Bool(_))
                ));
            }
        }
    }
}

#[test]
fn logical_reducers_preserve_text_coercion_order_and_later_errors() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=AND(FALSE,\"text\")", "FALSE"),
        ("=AND(0,\"text\")", "FALSE"),
        ("=AND(FALSE,\"1\")", "FALSE"),
        ("=AND(\"text\",FALSE)", "#VALUE!"),
        ("=AND(TRUE,\"text\")", "#VALUE!"),
        ("=AND(\"1\",1)", "#VALUE!"),
        ("=OR(TRUE,\"text\")", "TRUE"),
        ("=OR(1,\"text\")", "TRUE"),
        ("=OR(FALSE,\"text\")", "#VALUE!"),
        ("=OR(\"text\",TRUE)", "#VALUE!"),
        ("=XOR(TRUE,\"text\")", "#VALUE!"),
        ("=AND(FALSE,\"text\",NA())", "#N/A"),
        ("=OR(TRUE,\"text\",1/0)", "#DIV/0!"),
        ("=AND(FALSE,\"text\",{1,#NUM!})", "#NUM!"),
        ("=AND(FALSE,NA(),1/0)", "#N/A"),
        ("=OR(TRUE,1/0,NA())", "#DIV/0!"),
        ("=AND(FALSE,CONCAT(\"te\",\"xt\"))", "FALSE"),
        ("=AND(FALSE,\"TRUE\")", "FALSE"),
        ("=OR(TRUE,\"FALSE\")", "TRUE"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn logical_reducers_distinguish_direct_text_references_and_array_elements() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "'TRUE"),
            (0, 1, 0, "'FALSE"),
            (0, 2, 0, "'1"),
            (0, 3, 0, "'"),
            (0, 4, 0, "TRUE"),
        ],
        LIMIT,
    )
    .unwrap();
    for name in ["AND", "OR", "XOR"] {
        for (args, want) in [
            ("\"TRUE\"", "TRUE"),
            ("\"false\"", "FALSE"),
            ("\"0\"", "#VALUE!"),
            ("\"1\"", "#VALUE!"),
            ("\"\",TRUE", "TRUE"),
            ("\"text\",FALSE", "#VALUE!"),
            ("\"1\",1", "#VALUE!"),
            ("0,\"0\"", if name == "AND" { "FALSE" } else { "#VALUE!" }),
            ("{\"text\",TRUE}", "TRUE"),
            ("{\"TRUE\",FALSE}", "FALSE"),
            ("{\"text\",\"TRUE\"}", "#VALUE!"),
            ("A1:A4", "#VALUE!"),
            ("A1:A5", "TRUE"),
            ("A1", "#VALUE!"),
            ("Z99", "#VALUE!"),
            ("Z99,TRUE", "TRUE"),
            (",", "FALSE"),
        ] {
            let formula = format!("={name}({args})");
            b.edit(&[(0, 0, 3, &formula)], LIMIT).unwrap();
            assert_eq!(b.display(0, 0, 3, LIMIT).unwrap(), want, "{formula}");
        }
    }
    for (formula, want) in [
        ("=AND({TRUE;FALSE})", "FALSE"),
        ("=OR({TRUE;FALSE})", "TRUE"),
        ("=XOR({TRUE,TRUE;FALSE,TRUE})", "TRUE"),
        ("=XOR({1,0;2,-3},TRUE)", "FALSE"),
        ("=AND(TRUE,)", "FALSE"),
        ("=OR(FALSE,)", "FALSE"),
    ] {
        b.edit(&[(0, 0, 3, formula)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 3, LIMIT).unwrap(), want, "{formula}");
    }
}

#[test]
fn logical_reducers_report_catchable_arity_and_propagate_late_errors() {
    let mut b = Spreadsheet::new();
    for name in ["AND", "OR", "XOR"] {
        for (args, want) in [
            ("", "#ERROR!"),
            ("\"text\"", "#VALUE!"),
            ("1,#N/A", "#N/A"),
            ("0,1/0", "#DIV/0!"),
            ("TRUE,{\"text\",#NUM!}", "#NUM!"),
            ("FALSE,{TRUE;#REF!}", "#REF!"),
        ] {
            let formula = format!("={name}({args})");
            b.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), want, "{formula}");
        }
        let accepted = format!("={name}({})", vec!["TRUE"; 255].join(","));
        b.edit(&[(0, 0, 0, &accepted)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "TRUE");
        let caught = format!(
            "=IFERROR({name}({}),\"caught\")",
            vec!["TRUE"; 256].join(",")
        );
        b.edit(&[(0, 0, 0, &caught)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "caught");
        let caught = format!("=IFERROR({name}(),9)");
        b.edit(&[(0, 0, 0, &caught)], LIMIT).unwrap();
        assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "9");
    }
    b.edit(
        &[
            (0, 0, 0, "=IFERROR(AND(FALSE,1/0),7)"),
            (0, 1, 0, "=IFERROR(OR(TRUE,1/0),8)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 0, LIMIT).unwrap(), "7");
    assert_eq!(b.display(0, 1, 0, LIMIT).unwrap(), "8");
}

#[test]
fn logical_reducers_read_sparse_last_rows_and_delayed_spills() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "text"),
            (0, 1048575, 0, "TRUE"),
            (0, 0, 2, "=AND(A:A)"),
            (0, 1, 2, "=OR(A:A)"),
            (0, 2, 2, "=XOR(A:A)"),
            (0, 3, 2, "=AND(E2:E3>0)"),
            (0, 4, 2, "=XOR(E2:E3)"),
            (0, 0, 4, "=SEQUENCE(3)"),
        ],
        200_000,
    )
    .unwrap();
    for (r, want) in [
        (0, "TRUE"),
        (1, "TRUE"),
        (2, "TRUE"),
        (3, "TRUE"),
        (4, "FALSE"),
    ] {
        assert_eq!(b.display(0, r, 2, LIMIT).unwrap(), want);
    }
    b.edit(
        &[(0, 1048575, 0, "FALSE"), (0, 0, 4, "=SEQUENCE(1)")],
        200_000,
    )
    .unwrap();
    assert_eq!(b.display(0, 0, 2, LIMIT).unwrap(), "FALSE");
    assert_eq!(b.display(0, 4, 2, LIMIT).unwrap(), "#VALUE!");
}

#[test]
fn logical_reducers_keep_atomic_budget_failure_and_roundtrip_types() {
    let mut b = Spreadsheet::new();
    b.edit(
        &[
            (0, 0, 0, "=AND({\"text\",TRUE})"),
            (0, 1, 0, "=OR({\"FALSE\",FALSE})"),
            (0, 2, 0, "=XOR({1,1,1})"),
            (0, 3, 0, "=OR({\"text\",#N/A})"),
        ],
        LIMIT,
    )
    .unwrap();
    let before = b.to_json();
    assert!(
        b.edit(&[(0, 0, 0, "=AND(SEQUENCE(100000))")], 100_000)
            .is_err()
    );
    assert_eq!(b.to_json(), before);
    for b in [
        Spreadsheet::from_json(&before, LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        b,
    ] {
        for (r, want) in [(0, "TRUE"), (1, "FALSE"), (2, "TRUE"), (3, "#N/A")] {
            assert_eq!(b.display(0, r, 0, LIMIT).unwrap(), want);
        }
    }
}

#[test]
fn logical_reducers_reject_invalid_approval_text_through_xlsx_save() {
    // Minimized from Apache POI FormulaEvalTestData_Copy.xlsx, retaining
    // Excel's AND("1",1) formula and #VALUE! cache at J136. Source (Apache-2.0):
    // https://github.com/apache/poi/blob/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/FormulaEvalTestData_Copy.xlsx
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/excel-and-numeric-text.xlsx"),
        LIMIT,
    )
    .unwrap();
    // Exercise the model writer rather than the unchanged-package fast path.
    book.source_package = None;
    let saved = book.export_xlsx(LIMIT).unwrap();
    let parts = crate::commands::structured::read_office_archive(&saved);
    let sheet = std::str::from_utf8(parts.get("xl/worksheets/sheet1.xml").unwrap()).unwrap();
    assert!(sheet.contains("<v>#VALUE!</v>"), "{sheet}");
    let restored = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(restored.display(0, 135, 9, LIMIT).unwrap(), "#VALUE!");

    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=IFERROR(IF(AND(\"1\",1),4250,0),0)"),
            (0, 1, 0, "=IFERROR(IF(OR(\"1\",1),4250,0),0)"),
            (0, 2, 0, "=IFERROR(IF(AND(TRUE,1),4250,0),0)"),
            (0, 3, 0, "=IFERROR(IF(OR(FALSE,1),4250,0),0)"),
        ],
        LIMIT,
    )
    .unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    for book in [book, Spreadsheet::import_xlsx(&saved, LIMIT).unwrap()] {
        for (row, expected) in [(0, "0"), (1, "0"), (2, "4250"), (3, "4250")] {
            assert_eq!(book.display(0, row, 0, LIMIT).unwrap(), expected);
        }
    }
}

// Empty scalar strings are ignored in the original IronCalc AND_OR_XOR.xlsx
// Excel caches (C52:E53), f93662006b8fb1c401dc870bbda26c5d60ac6037, MIT.
// Numeric/nonempty scalar text still follows the Apache POI regression above.
#[test]
fn logical_reducers_ignore_empty_scalar_strings_without_hiding_errors() {
    for function in ["AND", "OR", "XOR"] {
        for (arguments, expected) in [
            ("\"\",TRUE", "TRUE"),
            ("\"\",FALSE", "FALSE"),
            ("TRUE,\"\"", "TRUE"),
            ("FALSE,\"\"", "FALSE"),
            ("\"\",\"\"", "#VALUE!"),
            ("\" \",TRUE", "#VALUE!"),
            ("\"1\",1", "#VALUE!"),
            ("\"\",1/0", "#DIV/0!"),
            ("NA(),\"\"", "#N/A"),
            ("IF(TRUE,\"\",1),TRUE", "TRUE"),
            ("LET(empty,\"\",empty),FALSE", "FALSE"),
        ] {
            let formula = format!("={function}({arguments})");
            let mut book = Spreadsheet::new();
            book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
            assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
        }
    }
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=AND(\"\",TRUE)"),
            (0, 1, 0, "=OR(\"\",FALSE)"),
            (0, 2, 0, "=XOR(\"\",TRUE)"),
        ],
        LIMIT,
    )
    .unwrap();
    let json = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let xlsx = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    for restored in [book, json, xlsx] {
        for (row, expected) in ["TRUE", "FALSE", "TRUE"].iter().enumerate() {
            assert_eq!(restored.display(0, row, 0, LIMIT).unwrap(), *expected);
        }
    }
}
