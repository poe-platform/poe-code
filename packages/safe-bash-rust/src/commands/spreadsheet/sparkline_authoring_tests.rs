// SPDX-License-Identifier: MPL-2.0
// Adapted behavior from LibreOffice sc/qa/unit/ucalc_sparkline.cxx,
// 94a89768afa24e0b0626e417d2b771331157071b; see sparkline-NOTICE.md.
use super::{NamedExpression, SparklineGroup, Spreadsheet};
use std::collections::BTreeMap;
const LIMIT: usize = 1_000_000;
fn group() -> SparklineGroup {
    SparklineGroup {
        uid: Some("{B062F6BC-C55D-4620-94D5-0AA7201F293E}".into()),
        attributes: [("type".into(), "line".into())].into(),
        colors: BTreeMap::new(),
        formula: None,
        sparklines: Vec::new(),
    }
}
#[test]
fn libreoffice_insert_splits_columns_into_one_shared_group() {
    let book = Spreadsheet::new();
    let result = book
        .create_sparklines(0, "A1:D6", [6, 0, 6, 3], group(), LIMIT)
        .unwrap();
    assert_eq!(result.uid, group().uid);
    assert_eq!(result.sparklines.len(), 4);
    for (index, line) in result.sparklines.iter().enumerate() {
        assert_eq!((line.row, line.column), (6, index));
        let col = char::from(b'A' + index as u8);
        assert_eq!(line.formula, format!("Sheet1!{col}1:{col}6"));
    }
}
#[test]
fn insert_splits_rows_and_qualifies_a_quoted_source_sheet() {
    let mut book = Spreadsheet::new();
    book.rename_sheet(0, "O'Brien Data", LIMIT).unwrap();
    book.add_sheet("Output").unwrap();
    let result = book
        .create_sparklines(1, "'O''Brien Data'!A1:D6", [0, 0, 5, 0], group(), LIMIT)
        .unwrap();
    for (index, line) in result.sparklines.iter().enumerate() {
        assert_eq!((line.row, line.column), (index, 0));
        assert_eq!(
            line.formula,
            format!("'O''Brien Data'!A{}:D{}", index + 1, index + 1)
        );
    }
}
#[test]
fn a_single_sparkline_retains_named_sources_and_absolute_markers() {
    let mut book = Spreadsheet::new();
    book.set_named_expression(
        None,
        NamedExpression {
            name: "Samples".into(),
            sheet: None,
            expression: "$A$1:$A$6".into(),
            openformula: None,
            position: (0, 0, 0),
            compiled: None,
        },
        LIMIT,
    )
    .unwrap();
    for (source, expected) in [
        ("Samples", "[0]!Samples"),
        ("$A$1:$A$6", "Sheet1!$A$1:$A$6"),
        ("A1", "Sheet1!A1"),
    ] {
        let result = book
            .create_sparklines(0, source, [6, 0, 6, 0], group(), LIMIT)
            .unwrap();
        assert_eq!(result.sparklines[0].formula, expected);
    }
}
#[test]
fn invalid_shapes_ranges_styles_and_budgets_leave_the_workbook_unchanged() {
    let book = Spreadsheet::new();
    let before = book.to_json();
    for (source, target) in [
        ("A1:D6", [6, 0, 6, 0]),
        ("A1:D6", [6, 0, 6, 2]),
        ("A1:D6", [6, 0, 7, 1]),
        ("A1:D6", [6, 3, 6, 0]),
        ("#REF!", [6, 0, 6, 0]),
        ("MissingName", [6, 0, 6, 0]),
        ("1+2", [6, 0, 6, 0]),
        ("A1", [1_048_576, 0, 1_048_576, 0]),
    ] {
        assert!(
            book.create_sparklines(0, source, target, group(), LIMIT)
                .is_err(),
            "{source} {target:?}"
        );
    }
    let mut invalid = group();
    invalid.attributes.insert("lineWeight".into(), "NaN".into());
    assert!(
        book.create_sparklines(0, "A1:A6", [6, 0, 6, 0], invalid, LIMIT)
            .is_err()
    );
    assert!(
        book.create_sparklines(0, "A1:XFD1", [6, 0, 6, 16383], group(), 32)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
#[test]
fn date_axis_is_a_shared_source_and_must_match_each_members_length() {
    let book = Spreadsheet::new();
    let mut template = group();
    template.attributes.insert("dateAxis".into(), "1".into());
    template.formula = Some("A1:A6".into());
    let result = book
        .create_sparklines(0, "B1:D6", [6, 1, 6, 3], template.clone(), LIMIT)
        .unwrap();
    assert_eq!(result.formula.as_deref(), Some("Sheet1!A1:A6"));
    template.formula = Some("A1:A5".into());
    assert!(
        book.create_sparklines(0, "B1:D6", [6, 1, 6, 3], template, LIMIT)
            .is_err()
    );
}

#[test]
fn authoring_normalizes_formula_markers_and_checks_manual_axis_pairs() {
    let book = Spreadsheet::new();
    let result = book
        .create_sparklines(0, " = $A$1:$A$6 ", [6, 0, 6, 0], group(), LIMIT)
        .unwrap();
    assert_eq!(result.sparklines[0].formula, "Sheet1!$A$1:$A$6");
    let mut template = group();
    template
        .attributes
        .insert("minAxisType".into(), "custom".into());
    assert!(
        book.create_sparklines(0, "A1:A6", [6, 0, 6, 0], template.clone(), LIMIT)
            .is_err()
    );
    template.attributes.insert("manualMin".into(), "10".into());
    template
        .attributes
        .insert("maxAxisType".into(), "custom".into());
    template.attributes.insert("manualMax".into(), "1".into());
    assert!(
        book.create_sparklines(0, "A1:A6", [6, 0, 6, 0], template.clone(), LIMIT)
            .is_err()
    );
    template.attributes.insert("manualMax".into(), "10".into());
    assert!(
        book.create_sparklines(0, "A1:A6", [6, 0, 6, 0], template, LIMIT)
            .is_ok()
    );
}

#[test]
fn structured_references_remain_live_and_creation_does_not_sample_cells() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "Amount"),
            (0, 1, 0, "1"),
            (0, 2, 0, "2"),
            (0, 3, 0, "=RAND()"),
        ],
        LIMIT,
    )
    .unwrap();
    book.add_table(0, "Sales", [0, 0, 3, 0], LIMIT).unwrap();
    let before = book.to_json();
    let result = book
        .create_sparklines(0, "Sales[Amount]", [0, 2, 0, 2], group(), LIMIT)
        .unwrap();
    assert_eq!(result.sparklines[0].formula, "Sales[Amount]");
    assert_eq!(book.to_json(), before);
}

#[test]
fn editing_options_can_preserve_an_imported_broken_source() {
    let mut imported = group();
    imported.sparklines.push(super::Sparkline {
        row: 0,
        column: 0,
        formula: "#REF!".into(),
    });
    imported.attributes.insert("type".into(), "column".into());
    assert!(imported.validate_options().is_ok());
    assert!(
        Spreadsheet::new()
            .create_sparklines(0, "#REF!", [0, 0, 0, 0], imported, LIMIT)
            .is_err()
    );
}
