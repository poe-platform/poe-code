use super::{AxisEdit, edit_axis_formula_references};
const LIMIT: usize = 1024 * 1024;
fn sheets() -> Vec<String> {
    ["First sheet", "Middle", "Last's sheet", "Totals"]
        .map(str::to_owned)
        .to_vec()
}

#[test]
fn band_shifts_apply_libreoffice_shared_rectangle_rules() {
    // LibreOffice token.cxx shrinkRange/expandRange/AdjustReferenceOnShift,
    // d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a (MPL-2.0), no edge expansion.
    let cases = [
        (0, 2, Some((2, 4))),
        (2, 2, Some((2, 4))),
        (3, 2, Some((2, 6))),
        (4, 1, Some((2, 5))),
        (5, 1, Some((2, 4))),
        (0, -2, Some((2, 4))),
        (1, -2, Some((1, 2))),
        (2, -1, Some((2, 3))),
        (3, -1, Some((2, 3))),
        (4, -1, Some((2, 3))),
        (2, -3, None),
        (5, -1, Some((2, 4))),
    ];
    for columns in [false, true] {
        for reversed in [false, true] {
            let range = |(a, b): (usize, usize)| {
                let (a, b) = if reversed { (b, a) } else { (a, b) };
                if columns {
                    format!(
                        "${}$1:${}$2",
                        char::from(b'A' + a as u8),
                        char::from(b'A' + b as u8)
                    )
                } else {
                    format!("$A${}:$B${}", a + 1, b + 1)
                }
            };
            let source = format!("SUM('First sheet:Last''s sheet'!{})", range((2, 4)));
            for band in [[0, 1], [0, 0], [1, 1], [2, 3], [0, 3]] {
                for sheet in 0..4 {
                    for (start, delta, expected) in cases {
                        let expected = if sheet == 3 || band[0] > 0 || band[1] < 1 {
                            Some((2, 4))
                        } else {
                            expected
                        };
                        let expected = expected.map_or_else(
                            || "SUM(#REF!)".into(),
                            |area| format!("SUM('First sheet:Last''s sheet'!{})", range(area)),
                        );
                        let edit = AxisEdit {
                            sheet,
                            columns,
                            start,
                            delta,
                            band: Some(band),
                        };
                        assert_eq!(
                            edit_axis_formula_references(&source, &sheets(), 3, edit, &mut {
                                LIMIT
                            })
                            .unwrap(),
                            expected,
                            "columns={columns} band={band:?} sheet={sheet} start={start} delta={delta}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn band_shifts_distinguish_single_sheet_and_multisheet_edges() {
    for (columns, start, delta, band, source, expected) in [
        (
            false,
            2,
            2,
            [2, 3],
            "Middle!$C$3+SUM('First sheet:Last''s sheet'!$C$3:D5)",
            "Middle!$C$5+SUM('First sheet:Last''s sheet'!$C$3:D5)",
        ),
        (
            false,
            2,
            -1,
            [2, 3],
            "Middle!C3+SUM('First sheet:Last''s sheet'!C3)",
            "#REF!+SUM(#REF!)",
        ),
        (
            true,
            2,
            2,
            [2, 4],
            "Middle!$C$3+SUM('First sheet:Last''s sheet'!$C$3:D5)",
            "Middle!$E$3+SUM('First sheet:Last''s sheet'!$C$3:D5)",
        ),
        (
            true,
            2,
            -1,
            [2, 4],
            "Middle!C3+SUM('First sheet:Last''s sheet'!C3)",
            "#REF!+SUM(#REF!)",
        ),
        (
            false,
            2,
            2,
            [2, 3],
            "SUM(Middle!C:C)+SUM('First sheet:Last''s sheet'!$3:5)",
            "SUM(Middle!C:C)+SUM('First sheet:Last''s sheet'!$3:5)",
        ),
        (
            true,
            2,
            2,
            [2, 4],
            "SUM(Middle!3:3)+SUM('First sheet:Last''s sheet'!$C:D)",
            "SUM(Middle!3:3)+SUM('First sheet:Last''s sheet'!$C:D)",
        ),
        (
            false,
            2,
            2,
            [2, 3],
            "Middle!C3+'[book.xlsx]Middle'!C3",
            "Middle!C5+'[book.xlsx]Middle'!C3",
        ),
    ] {
        let edit = AxisEdit {
            sheet: 1,
            columns,
            start,
            delta,
            band: Some(band),
        };
        assert_eq!(
            edit_axis_formula_references(source, &sheets(), 3, edit, &mut { LIMIT }).unwrap(),
            expected
        );
    }
}

#[test]
fn cell_band_limits_noops_and_resource_bounds_are_checked() {
    for columns in [false, true] {
        let maximum = if columns { 16_384 } else { 1_048_576 };
        let other = if columns { 1_048_576 } else { 16_384 };
        for (sheet, start, delta, band) in [
            (4, 2, 1, [0, 1]),
            (1, maximum, 1, [0, 1]),
            (1, 2, i32::MIN, [0, 1]),
            (1, 2, 1, [2, 1]),
            (1, 2, 1, [0, other]),
        ] {
            let edit = AxisEdit {
                sheet,
                columns,
                start,
                delta,
                band: Some(band),
            };
            assert!(
                edit_axis_formula_references("A1", &sheets(), 3, edit, &mut { LIMIT }).is_err()
            );
        }
        let edit = AxisEdit {
            sheet: 1,
            columns,
            start: 2,
            delta: 0,
            band: Some([0, 1]),
        };
        let source = "SUM('First sheet:Last''s sheet'!A1:B4)";
        assert_eq!(
            edit_axis_formula_references(source, &sheets(), 3, edit, &mut { LIMIT }).unwrap(),
            source
        );
        assert!(edit_axis_formula_references(source, &sheets(), 4, edit, &mut { LIMIT }).is_err());
        assert!(edit_axis_formula_references(source, &sheets(), 3, edit, &mut 0).is_err());
    }
}

#[test]
fn whole_axis_spans_ignore_partial_bands_but_accept_full_bands() {
    for (columns, source, expected, partial, full) in [
        (
            false,
            "SUM('First sheet:Last''s sheet'!$3:5)",
            "SUM('First sheet:Last''s sheet'!$3:7)",
            [0, 10],
            [0, 16_383],
        ),
        (
            true,
            "SUM('First sheet:Last''s sheet'!$C:E)",
            "SUM('First sheet:Last''s sheet'!$C:G)",
            [0, 10],
            [0, 1_048_575],
        ),
    ] {
        let edit = AxisEdit {
            sheet: 1,
            columns,
            start: 3,
            delta: 2,
            band: Some(partial),
        };
        assert_eq!(
            edit_axis_formula_references(source, &sheets(), 3, edit, &mut { LIMIT }).unwrap(),
            source
        );
        assert_eq!(
            edit_axis_formula_references(
                source,
                &sheets(),
                3,
                AxisEdit {
                    band: Some(full),
                    ..edit
                },
                &mut { LIMIT }
            )
            .unwrap(),
            expected
        );
    }
}
