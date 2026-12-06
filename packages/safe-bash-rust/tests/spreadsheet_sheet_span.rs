use safe_bash_rust::commands::spreadsheet::edit_sheet_span_range;

// Original engine cases follow LibreOffice token.cxx shrinkRange/expandRange
// and AdjustReferenceOnShift, d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a (MPL-2.0).
#[test]
fn one_rectangle_follows_partial_sheet_insertions_and_deletions() {
    for columns in [false, true] {
        for (start, delta, expected) in [
            (0, 2, Some((2, 4))),
            (2, 1, Some((2, 4))),
            (3, 2, Some((2, 6))),
            (4, 1, Some((2, 5))),
            (5, 1, Some((2, 4))),
            (0, -1, Some((2, 4))),
            (0, -3, Some((0, 1))),
            (2, -1, Some((2, 3))),
            (3, -1, Some((2, 3))),
            (4, -1, Some((2, 3))),
            (4, -2, Some((2, 3))),
            (3, -5, Some((2, 2))),
            (1, -4, None),
            (5, -2, Some((2, 4))),
        ] {
            for reverse in [false, true] {
                let bounds = if reverse { (4, 2) } else { (2, 4) };
                let expected = expected.map(|(a, b)| if reverse { (b, a) } else { (a, b) });
                assert_eq!(
                    edit_sheet_span_range(bounds, columns, start, delta).unwrap(),
                    expected
                );
            }
        }
    }
}

#[test]
fn worksheet_limits_and_invalid_edits_are_checked_before_arithmetic() {
    for columns in [false, true] {
        let maximum = if columns { 16_384 } else { 1_048_576 };
        assert_eq!(
            edit_sheet_span_range((maximum - 3, maximum - 1), columns, maximum - 2, 2).unwrap(),
            Some((maximum - 3, maximum - 1))
        );
        for (range, start, delta) in [
            ((0, maximum), 0, 1),
            ((usize::MAX, 0), 0, 1),
            ((0, 1), usize::MAX, 1),
            ((0, 1), maximum, -1),
            ((0, 1), 0, 0),
            ((0, 1), 0, i32::MIN),
            ((0, 1), maximum - 1, -2),
            ((0, 1), 0, i32::MAX),
        ] {
            assert!(edit_sheet_span_range(range, columns, start, delta).is_err());
        }
    }
}
