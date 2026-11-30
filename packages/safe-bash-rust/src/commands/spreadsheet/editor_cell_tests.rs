// Reference contracts from IronCalc f936620 information::fn_cell (MIT) and
// Univer 4767b3b information/cell (Apache-2.0); see adjacent license files.
use super::Spreadsheet;
const LIMIT: usize = 10_000_000;

#[test]
fn cell_metadata_reads_references_without_evaluating_contents() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=CELL(\"address\",A1)", "$A$1"),
        ("=CELL(\"address\")", "$A$1"),
        ("=CELL(\"row\",A:A)", "1"),
        ("=CELL(\"col\",1:1048576)", "1"),
        ("=CELL(\"address\",XFD1048576)", "$XFD$1048576"),
        ("=CELL(\"address\",INDIRECT(\"C8:B2\"))", "$B$2"),
        ("=CELL(\"col\",INDEX(A:A,1))", "1"),
        ("=CELL(\"address\",OFFSET(A1,1,1))", "$B$2"),
        ("=CELL(\"type\",Z1048576)", "b"),
        ("=CELL(\"contents\",Z1048576)", "0"),
        ("=TYPE(CELL(\"address\",A1))", "2"),
    ] {
        book.edit(&[(0, 0, 0, formula)], 100_000).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn cell_selector_arrays_and_cross_sheet_references_keep_shape_and_names() {
    let mut book = Spreadsheet::new();
    book.add_sheet("O'Brien").unwrap();
    book.edit(
        &[
            (1, 1, 2, "=1/0"),
            (
                0,
                0,
                0,
                "=CELL({\"address\",\"row\",\"col\";\"type\",\"contents\",#N/A},'O''Brien'!C2)",
            ),
            (0, 3, 0, "address"),
            (0, 4, 0, "type"),
            (0, 3, 1, "=CELL(A4:A5,'O''Brien'!C2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, column, expected) in [
        (0, 0, "'O''Brien'!$C$2"),
        (0, 1, "2"),
        (0, 2, "3"),
        (1, 0, "v"),
        (1, 1, "#DIV/0!"),
        (1, 2, "#N/A"),
        (3, 1, "'O''Brien'!$C$2"),
        (4, 1, "v"),
    ] {
        assert_eq!(book.display(0, row, column, LIMIT).unwrap(), expected);
    }
    let before = book.to_json();
    assert!(book.edit(&[(0, 0, 4, "=CELL(A:A,B1)")], 100_000).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn cell_type_classifies_errors_and_contents_recalculates_after_roundtrips() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=1/0"),
            (0, 1, 0, "text"),
            (0, 2, 0, "TRUE"),
            (0, 3, 0, "=\"\""),
            (0, 4, 0, "3.4"),
            (0, 0, 1, "=CELL(\"type\",A1)"),
            (0, 1, 1, "=CELL(\"type\",A2)"),
            (0, 2, 1, "=CELL(\"TYPE\",A3)"),
            (0, 3, 1, "=CELL(\"type\",A4)"),
            (0, 4, 1, "=CELL(\"contents\",A5:A1048576)"),
            (0, 5, 1, "=CELL(\"contents\",A1:A5)"),
            (0, 6, 1, "=CELL(\"address\",A1:A5)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut copy in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (row, expected) in ["v", "l", "v", "l", "3.4", "#DIV/0!", "$A$1"]
            .iter()
            .enumerate()
        {
            assert_eq!(
                copy.display(0, row, 1, LIMIT).unwrap(),
                *expected,
                "row {row}"
            );
        }
        copy.edit(&[(0, 4, 0, "42"), (0, 0, 0, "changed")], LIMIT)
            .unwrap();
        assert_eq!(copy.display(0, 4, 1, LIMIT).unwrap(), "42");
        assert_eq!(copy.display(0, 0, 1, LIMIT).unwrap(), "l");
        assert_eq!(copy.display(0, 5, 1, LIMIT).unwrap(), "changed");
    }
}

#[test]
fn cell_rejects_invalid_info_types_and_non_references() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=CELL()", "#ERROR!"),
        ("=CELL(\"row\",A1,A2)", "#ERROR!"),
        ("=CELL(\"unknown\",A1)", "#VALUE!"),
        ("=CELL(TRUE)", "#VALUE!"),
        ("=CELL(2)", "#VALUE!"),
        ("=CELL(\"\")", "#VALUE!"),
        ("=CELL(NA(),A1)", "#N/A"),
        ("=CELL(\"row\",#REF!)", "#REF!"),
        ("=CELL(\"row\",42)", "#N/A"),
        ("=CELL(\"row\",{1,2})", "#N/A"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn cell_prefix_reads_text_alignment_and_sheet_reads_names() {
    use super::{Style, Value};
    use std::sync::Arc;
    // Google Sheets CELL contract: https://support.google.com/docs/answer/3267071
    let mut book = Spreadsheet::new();
    book.add_sheet("O'Brien").unwrap();
    for (alignment, expected) in [
        ("general", "'"),
        ("left", "'"),
        ("right", "\""),
        ("center", "^"),
        ("fill", ""),
        ("justify", ""),
        ("centerContinuous", ""),
        ("distributed", ""),
    ] {
        book.edit(&[(1, 0, 0, "text")], LIMIT).unwrap();
        let mut cell = book.cell(1, 0, 0).unwrap().into_owned();
        cell.style = Some(Arc::new(Style {
            attributes: vec![("HAlign", alignment.into())],
            ..Default::default()
        }));
        book.replace_cells(vec![(1, 0, 0, Some(cell))], LIMIT)
            .unwrap();
        book.edit(
            &[(0, 0, 0, "=CELL({\"prefix\",\"sheet\"},'O''Brien'!A1:B2)")],
            LIMIT,
        )
        .unwrap();
        assert_eq!(
            book.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{alignment}"
        );
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), "O'Brien");
        assert!(matches!(
            book.cell(0, 0, 0).unwrap().value,
            Some(Value::Text(_))
        ));
    }
    for alignment in ["general", "left", "center", "right"] {
        for input in ["42", "TRUE", "=1/0", "", "=\"\""] {
            book.edit(&[(1, 0, 0, input)], LIMIT).unwrap();
            let mut cell = book.cell(1, 0, 0).unwrap().into_owned();
            cell.style = Some(Arc::new(Style {
                attributes: vec![("HAlign", alignment.into())],
                ..Default::default()
            }));
            book.replace_cells(vec![(1, 0, 0, Some(cell))], LIMIT)
                .unwrap();
            let expected = if input == "=\"\"" {
                match alignment {
                    "right" => "\"",
                    "center" => "^",
                    _ => "'",
                }
            } else {
                ""
            };
            assert_eq!(
                book.display(0, 0, 0, LIMIT).unwrap(),
                expected,
                "{alignment}: {input}"
            );
        }
    }
    book.edit(
        &[
            (0, 2, 0, "=CELL(\"sheet\",A3)"),
            (0, 3, 0, "=CELL(\"sheet\",#REF!)"),
        ],
        LIMIT,
    )
    .unwrap();
    assert_eq!(book.display(0, 2, 0, LIMIT).unwrap(), "Sheet1");
    assert_eq!(book.display(0, 3, 0, LIMIT).unwrap(), "#REF!");
}

#[test]
fn cell_prefix_inherits_styles_and_recalculates_after_reopening() {
    use super::{Style, model::Axis};
    use std::sync::Arc;
    let style = |align: &str| {
        Arc::new(Style {
            attributes: vec![("HAlign", align.into())],
            ..Default::default()
        })
    };
    let mut book = Spreadsheet::new();
    book.options.default_style = Some(style("right"));
    book.sheets[0].columns.insert(
        0,
        Axis {
            style: Some(style("center")),
            ..Default::default()
        },
    );
    book.sheets[0].rows.insert(
        1,
        Axis {
            style: Some(style("left")),
            ..Default::default()
        },
    );
    book.edit(
        &[
            (0, 0, 0, "text"),
            (0, 1, 0, "text"),
            (0, 2, 1, "text"),
            (0, 0, 3, "=CELL(\"prefix\",A1)"),
            (0, 1, 3, "=CELL(\"prefix\",A2)"),
            (0, 2, 3, "=CELL(\"prefix\",B3)"),
            (0, 3, 3, "=CELL(\"sheet\",A:A)"),
        ],
        LIMIT,
    )
    .unwrap();
    for mut copy in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for (row, expected) in ["^", "'", "\"", "Sheet1"].into_iter().enumerate() {
            assert_eq!(
                copy.display(0, row, 3, LIMIT).unwrap(),
                expected,
                "row {row}"
            );
        }
        copy.rename_sheet(0, "Sales 2026", LIMIT).unwrap();
        assert_eq!(copy.display(0, 3, 3, LIMIT).unwrap(), "Sales 2026");
        let mut cell = copy.cell(0, 0, 0).unwrap().into_owned();
        cell.style = Some(style("right"));
        let before = copy.to_json();
        assert!(
            copy.replace_cells(vec![(0, 0, 0, Some(cell.clone()))], 1)
                .is_err()
        );
        assert_eq!(copy.to_json(), before);
        copy.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
            .unwrap();
        assert_eq!(copy.display(0, 0, 3, LIMIT).unwrap(), "\"");
    }
}

#[test]
fn cell_color_inspects_the_negative_number_format_independently_of_contents() {
    // Google Sheets: https://support.google.com/docs/answer/3267071
    // The documented example is #,##0_);[Red](#,##0).
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 1, "=CELL(\"color\",A1)")], LIMIT)
        .unwrap();
    for (format, expected) in [
        ("General", "0"),
        ("#,##0_);[Red](#,##0)", "1"),
        ("[Red]0", "1"),
        ("[Red]0;0", "0"),
        ("0;[Blue]0", "0"),
        ("0;[rEd]0;[Blue]0;@", "1"),
        ("0;[Color3]0", "1"),
        ("0;[Color4]0", "0"),
        ("[Red][>=0]0;0", "0"),
        ("[Red][<0]0;0", "1"),
        (r#"0;"[Red]"0"#, "0"),
        (r"0;\[Red\]0", "0"),
        ("0;[Unknown]0", "0"),
    ] {
        for input in ["42", "-42", "0", "text", "TRUE", "=1/0", ""] {
            book.edit(&[(0, 0, 0, input)], LIMIT).unwrap();
            let mut cell = book.cell(0, 0, 0).unwrap().into_owned();
            cell.format = Some(format.into());
            book.replace_cells(vec![(0, 0, 0, Some(cell))], LIMIT)
                .unwrap();
            assert_eq!(
                book.display(0, 0, 1, LIMIT).unwrap(),
                expected,
                "{format}, {input}"
            );
        }
    }
}

#[test]
fn cell_color_keeps_inferred_and_authored_formats_after_reopening() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=CELL(\"color\",C1)"),
            (0, 0, 2, "=NPV(1,1)"),
            (0, 1, 0, "=CELL(\"color\",A2)"),
            (0, 2, 0, "=CELL({\"color\",\"type\"},C3)"),
            (0, 2, 2, "=1/0"),
            (0, 3, 0, "=CELL(\"color\",C4)"),
            (0, 3, 2, "=-1"),
        ],
        LIMIT,
    )
    .unwrap();
    for row in [1, 2] {
        let column = if row == 1 { 0 } else { 2 };
        let mut cell = book.cell(0, row, column).unwrap().into_owned();
        cell.format = Some("0;[Red](0)".into());
        book.replace_cells(vec![(0, row, column, Some(cell))], LIMIT)
            .unwrap();
    }
    for mut copy in [
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        book,
    ] {
        for row in 0..4 {
            assert_eq!(
                copy.display(0, row, 0, LIMIT).unwrap(),
                if row == 3 { "0" } else { "1" }
            );
        }
        assert_eq!(copy.display(0, 2, 1, LIMIT).unwrap(), "v");
        let mut cell = copy.cell(0, 0, 2).unwrap().into_owned();
        cell.format = Some("0.00".into());
        let before = copy.to_json();
        assert!(
            copy.replace_cells(vec![(0, 0, 2, Some(cell.clone()))], 1)
                .is_err()
        );
        assert_eq!(copy.to_json(), before);
        copy.replace_cells(vec![(0, 0, 2, Some(cell))], LIMIT)
            .unwrap();
        assert_eq!(copy.display(0, 0, 0, LIMIT).unwrap(), "0");
    }
}
