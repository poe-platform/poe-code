// Cases ported from Univer array/{flatten,array-constrain}/__tests__/index.spec.ts,
// 4767b3b309467c283bbd52b725536ca73861e0fc. Copyright 2023-present DreamNum Co., Ltd.
// Apache-2.0, LICENSE.Univer. Additional editor, persistence and resource regressions below.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn sheets_arrays_keep_text_boolean_and_empty_cells() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "'100"),
            (0, 0, 1, "FALSE"),
            (0, 1, 1, "'"),
            (0, 0, 3, "=FLATTEN(A1:B2)"),
            (0, 0, 5, "=ISTEXT(D1)"),
            (0, 1, 5, "=ISLOGICAL(D2)"),
            (0, 2, 5, "=ISNUMBER(D3)"),
            (0, 3, 5, "=ISTEXT(D4)"),
            (0, 5, 3, "=ARRAY_CONSTRAIN(A1:B2,2,2)"),
            (0, 5, 5, "=ISTEXT(D6)"),
            (0, 6, 5, "=ISLOGICAL(E6)"),
        ],
        LIMIT,
    )
    .unwrap();
    for r in [0, 1, 2, 3, 5, 6] {
        assert_eq!(book.display(0, r, 5, LIMIT).unwrap(), "TRUE", "row {r}");
    }
    assert_eq!(book.display(0, 2, 3, LIMIT).unwrap(), "0");
    assert_eq!(book.display(0, 3, 3, LIMIT).unwrap(), "");
}

#[test]
fn sheets_arrays_import_without_private_metadata() {
    let input=crate::commands::structured::write_zip_stored(&[
        ("xl/workbook.xml",br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#),
        ("xl/_rels/workbook.xml.rels",br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#),
        ("[Content_Types].xml",br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#),
        ("xl/worksheets/sheet1.xml",br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><f>FLATTEN({1,2;3,4},5)</f></c><c r="D1"><f>ARRAY_CONSTRAIN({1,2;3,4},2,1)</f></c></row></sheetData></worksheet>"#),
    ]);
    let book = Spreadsheet::import_xlsx(&input, LIMIT).unwrap();
    assert_eq!(book.display(0, 4, 0, LIMIT).unwrap(), "5");
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "3");
    assert_eq!(book.input(0, 0, 0), "=FLATTEN({1,2;3,4},5)");
    let bytes = book.export_xlsx(LIMIT).unwrap();
    let archive = crate::commands::structured::read_office_archive(&bytes);
    let sheet = std::str::from_utf8(&archive["xl/worksheets/sheet1.xml"]).unwrap();
    assert!(sheet.contains("FLATTEN({1,2;3,4},5)"));
    assert!(sheet.contains("ARRAY_CONSTRAIN({1,2;3,4},2,1)"));
}

#[test]
fn sheets_arrays_univer_flatten_keeps_argument_and_row_order() {
    for (formula, expected) in [
        ("=FLATTEN({1,2,3},4)", vec!["1", "2", "3", "4"]),
        (
            "=FLATTEN(A1:D2,\"test\")",
            vec![
                "1", "TRUE", "FALSE", "0", "0", "100", "-3", "#NAME?", "test",
            ],
        ),
        ("=FLATTEN(1,#N/A,3)", vec!["1", "#N/A", "3"]),
    ] {
        let mut book = Spreadsheet::new();
        book.edit(
            &[
                (0, 0, 0, "1"),
                (0, 0, 1, "TRUE"),
                (0, 0, 2, "FALSE"),
                (0, 1, 0, "0"),
                (0, 1, 1, "100"),
                (0, 1, 2, "-3"),
                (0, 1, 3, "#NAME?"),
                (0, 0, 5, formula),
            ],
            LIMIT,
        )
        .unwrap();
        for (r, expected) in expected.iter().enumerate() {
            assert_eq!(
                book.display(0, r, 5, LIMIT).unwrap(),
                *expected,
                "{formula}: {r}"
            );
        }
        assert_eq!(book.display(0, expected.len(), 5, LIMIT).unwrap(), "");
    }
}

#[test]
fn sheets_arrays_univer_constrain_dimensions_and_coercion() {
    for (source, rows, cols, expected) in [
        (
            "{1,2,3;4,5,6;7,8,9}",
            "2",
            "2",
            vec![vec!["1", "2"], vec!["4", "5"]],
        ),
        ("#NAME?", "2", "2", vec![vec!["#NAME?"]]),
        ("{1}", "2", "2", vec![vec!["1"]]),
        ("{1,2,3;4,5,6;7,8,9}", "", "2", vec![vec!["#REF!"]]),
        ("{1,2,3;4,5,6;7,8,9}", "-2", "2", vec![vec!["#NUM!"]]),
        ("{1,2,3;4,5,6;7,8,9}", "TRUE", "2", vec![vec!["1", "2"]]),
        (
            "{1,2,3;4,5,6;7,8,9}",
            "\"test\"",
            "2",
            vec![vec!["#VALUE!"]],
        ),
        ("{1,2,3;4,5,6;7,8,9}", "#NAME?", "2", vec![vec!["#NAME?"]]),
        (
            "{1,2,3;4,5,6;7,8,9}",
            "222",
            "2",
            vec![vec!["1", "2"], vec!["4", "5"], vec!["7", "8"]],
        ),
        ("{1,2;3,4}", "\"2.9\"", "1.9", vec![vec!["1"], vec!["3"]]),
        ("{1,2;3,4}", "-0.1", "1", vec![vec!["#NUM!"]]),
        ("{1,2;3,4}", "1", "0", vec![vec!["#REF!"]]),
        ("{1,2;3,4}", "0", "-1", vec![vec!["#NUM!"]]),
    ] {
        let formula = format!("=ARRAY_CONSTRAIN({source},{rows},{cols})");
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        for (r, row) in expected.iter().enumerate() {
            for (c, want) in row.iter().enumerate() {
                assert_eq!(
                    book.display(0, r, c, LIMIT).unwrap(),
                    *want,
                    "{formula}: {r},{c}"
                );
            }
        }
        assert_eq!(
            book.display(0, expected.len(), 0, LIMIT).unwrap(),
            "",
            "{formula}"
        );
        assert_eq!(
            book.display(0, 0, expected[0].len(), LIMIT).unwrap(),
            "",
            "{formula}"
        );
    }
}

#[test]
fn sheets_arrays_recalculate_spills_and_roundtrip() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=FLATTEN(D1:E2,\"end\")"),
            (0, 0, 3, "=SEQUENCE(2,2)"),
            (0, 0, 7, "=ARRAY_CONSTRAIN(A1#,3,1)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut restored in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.display(0, 3, 0, LIMIT).unwrap(), "4");
        assert_eq!(restored.display(0, 4, 0, LIMIT).unwrap(), "end");
        assert_eq!(restored.display(0, 2, 7, LIMIT).unwrap(), "3");
        restored
            .edit(&[(0, 0, 3, "=SEQUENCE(2,2,5)")], LIMIT)
            .unwrap();
        assert_eq!(restored.display(0, 3, 0, LIMIT).unwrap(), "8");
        assert_eq!(restored.display(0, 2, 7, LIMIT).unwrap(), "7");
    }
    book.edit(&[(0, 3, 0, "blocked")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), "#SPILL!");
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "blocked");
    book.edit(&[(0, 3, 0, "")], LIMIT).unwrap();
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "4");
}

#[test]
fn sheets_arrays_bound_allocations_and_leave_failed_edits_unchanged() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "7"),
            (0, 1, 0, "8"),
            (0, 0, 3, "=ARRAY_CONSTRAIN(A:XFD,2,1)"),
        ],
        100_000,
    )
    .unwrap();
    assert_eq!(book.display(0, 1, 3, LIMIT).unwrap(), "8");
    let before = book.to_json();
    for formula in ["=FLATTEN(A:C)", "=ARRAY_CONSTRAIN(A:C,1E300,1E300)"] {
        assert!(
            book.edit(&[(0, 0, 3, formula)], 20_000).is_err(),
            "{formula}"
        );
        assert_eq!(book.to_json(), before);
    }
    for formula in [
        "=FLATTEN()",
        "=ARRAY_CONSTRAIN({1,2},1)",
        "=ARRAY_CONSTRAIN({1,2},1,1,1)",
    ] {
        book.edit(&[(0, 0, 3, formula)], LIMIT).unwrap();
        assert_eq!(
            book.display(0, 0, 3, LIMIT).unwrap(),
            "#ERROR!",
            "{formula}"
        );
    }
}
