use safe_bash_rust::commands::spreadsheet::{
    DrawingAnchor, DrawingMarker, Filter, FilterField, Spreadsheet,
};
const LIMIT: usize = 64 * 1024 * 1024;
const BAR: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");
fn near(actual: [f64; 4], expected: [f64; 4]) {
    for (a, b) in actual.into_iter().zip(expected) {
        assert!((a - b).abs() <= 1. / 9525., "{actual:?} != {expected:?}");
    }
}

#[test]
fn original_excel_chart_modes_move_and_resize_without_changing_chart_xml() {
    for file in [
        BAR,
        include_bytes!("../fixtures/charts/chart_column01.xlsx").as_slice(),
        include_bytes!("../fixtures/charts/chart_scatter01.xlsx").as_slice(),
    ] {
        for mode in ["twoCell", "oneCell", "absolute"] {
            let mut book = Spreadsheet::import_xlsx(file, LIMIT).unwrap();
            let drawing = book.options.drawings.get_mut(&0).unwrap();
            drawing.xml = drawing.xml.replace(
                "<xdr:twoCellAnchor>",
                &format!("<xdr:twoCellAnchor editAs=\"{mode}\">"),
            );
            let original = book.options.drawings[&0]
                .anchors(&book.sheets[0], &mut { LIMIT })
                .unwrap()
                .remove(0);
            let xml = book.options.drawings[&0].charts.clone();
            let old = book
                .chart_bounds(0, std::slice::from_ref(&original), LIMIT)
                .unwrap()[0];
            near(
                old,
                book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                    .unwrap()[0]
                    .bounds,
            );
            assert_eq!(
                book.chart_anchor_at(0, &original, old, LIMIT).unwrap(),
                original
            );
            let wanted = [
                old[0] + 12.25,
                old[1] + 23.5,
                old[2] + 33.75,
                old[3] + 44.125,
            ];
            let next = book.chart_anchor_at(0, &original, wanted, LIMIT).unwrap();
            assert_eq!(
                std::mem::discriminant(&original),
                std::mem::discriminant(&next)
            );
            near(
                book.chart_bounds(0, std::slice::from_ref(&next), LIMIT)
                    .unwrap()[0],
                wanted,
            );
            book.options
                .drawings
                .get_mut(&0)
                .unwrap()
                .set_anchors(&book.sheets[0], &[next], &mut { LIMIT })
                .unwrap();
            assert_eq!(book.options.drawings[&0].charts, xml);
            near(
                book.render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                    .unwrap()[0]
                    .bounds,
                wanted,
            );
            let reopened =
                Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            near(
                reopened
                    .render_charts(0, [0., 0., 2000., 2000.], LIMIT)
                    .unwrap()[0]
                    .bounds,
                wanted,
            );
        }
    }
}

#[test]
fn geometry_round_trips_all_modes_and_does_not_snap_unchanged_hidden_axes() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.sheets[0].rows.entry(2).or_default().hidden = true;
    book.sheets[0].columns.entry(2).or_default().hidden = true;
    book.sheets[0].rows.entry(3).or_default().size = Some(27.25);
    book.sheets[0].columns.entry(3).or_default().size = Some(79.25);
    let from = DrawingMarker {
        row: 2,
        column: 2,
        row_offset: 0,
        column_offset: 0,
    };
    let to = DrawingMarker {
        row: 18,
        column: 8,
        row_offset: 4500,
        column_offset: 1000,
    };
    for anchor in [
        DrawingAnchor::TwoCell { from, to },
        DrawingAnchor::OneCell {
            from,
            width: 4572000,
            height: 2743200,
        },
        DrawingAnchor::Absolute {
            x: 4000,
            y: 8000,
            width: 4572000,
            height: 2743200,
        },
    ] {
        let before = book.to_json();
        let old = book
            .chart_bounds(0, std::slice::from_ref(&anchor), LIMIT)
            .unwrap()[0];
        assert_eq!(
            book.chart_anchor_at(0, &anchor, old, LIMIT).unwrap(),
            anchor
        );
        for change in [[19., 0., 0., 0.], [0., 17., 0., 0.], [0., 0., 30., 40.]] {
            let next = book
                .chart_anchor_at(
                    0,
                    &anchor,
                    std::array::from_fn(|i| old[i] + change[i]),
                    LIMIT,
                )
                .unwrap();
            near(
                book.chart_bounds(0, std::slice::from_ref(&next), LIMIT)
                    .unwrap()[0],
                std::array::from_fn(|i| old[i] + change[i]),
            );
            if let DrawingAnchor::TwoCell { from: point, .. }
            | DrawingAnchor::OneCell { from: point, .. } = next
            {
                if change[1] == 0. {
                    assert_eq!(point.row, from.row);
                    assert_eq!(point.row_offset, from.row_offset);
                }
                if change[0] == 0. {
                    assert_eq!(point.column, from.column);
                    assert_eq!(point.column_offset, from.column_offset);
                }
            }
        }
        assert_eq!(book.to_json(), before);
    }
}

#[test]
fn filtered_coordinates_find_visible_cells_and_never_hide_a_row_twice() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    book.sheets[0].rows.entry(2).or_default().hidden = true;
    book.sheets[0].filter = Some(Filter {
        column_visibility: true,
        area: [0, 0, 4, 2],
        show_buttons: true,
        fields: Some(
            [(
                0,
                FilterField {
                    color: None,
                    dynamic: None,
                    date_groups: vec![],
                    top: None,
                    hidden_rows: Some(vec![1, 2]),
                    custom: false,
                    conditions: vec![],
                    conjunction: false,
                },
            )]
            .into(),
        ),
    });
    let anchor = DrawingAnchor::TwoCell {
        from: DrawingMarker {
            row: 8,
            column: 4,
            row_offset: 0,
            column_offset: 0,
        },
        to: DrawingMarker {
            row: 20,
            column: 10,
            row_offset: 0,
            column_offset: 0,
        },
    };
    near(
        book.chart_bounds(0, std::slice::from_ref(&anchor), LIMIT)
            .unwrap()[0],
        [256., 120., 384., 240.],
    );
    let moved = book
        .chart_anchor_at(0, &anchor, [64., 20., 384., 240.], LIMIT)
        .unwrap();
    let DrawingAnchor::TwoCell { from, .. } = moved else {
        panic!("changed anchor mode")
    };
    assert_eq!(from.row, 3);
    assert_eq!(from.row_offset, 0);
    near(
        book.chart_bounds(0, std::slice::from_ref(&moved), LIMIT)
            .unwrap()[0],
        [64., 20., 384., 240.],
    );
}

#[test]
fn invalid_positions_and_exhausted_budgets_leave_the_workbook_unchanged() {
    let book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    let anchor = book.options.drawings[&0]
        .anchors(&book.sheets[0], &mut { LIMIT })
        .unwrap()
        .remove(0);
    let before = book.to_json();
    for bounds in [
        [-1., 0., 480., 288.],
        [0., 0., 0., 288.],
        [0., 0., 480., -1.],
        [f64::NAN, 0., 480., 288.],
        [0., 0., f64::INFINITY, 288.],
        [f64::MAX, 0., 480., 288.],
    ] {
        assert!(book.chart_anchor_at(0, &anchor, bounds, LIMIT).is_err());
    }
    assert!(
        book.chart_bounds(8, std::slice::from_ref(&anchor), LIMIT)
            .is_err()
    );
    assert!(
        book.chart_bounds(0, std::slice::from_ref(&anchor), 0)
            .is_err()
    );
    assert!(
        book.chart_anchor_at(0, &anchor, [0., 0., 480., 288.], 0)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn large_sparse_axis_batches_share_one_bounded_coordinate_projection() {
    let mut book = Spreadsheet::import_xlsx(BAR, LIMIT).unwrap();
    for row in (0..70_000).step_by(7) {
        let axis = book.sheets[0].rows.entry(row).or_default();
        axis.hidden = row % 3 == 0;
        axis.size = Some(23.125);
    }
    let anchors = (0..500)
        .map(|n| DrawingAnchor::OneCell {
            from: DrawingMarker {
                row: 70_000 + n,
                column: 4,
                row_offset: 123,
                column_offset: 456,
            },
            width: 4572000,
            height: 2743200,
        })
        .collect::<Vec<_>>();
    let bounds = book.chart_bounds(0, &anchors, 4 * 1024 * 1024).unwrap();
    assert_eq!(bounds.len(), anchors.len());
    for pair in bounds.windows(2) {
        assert_eq!(pair[1][1] - pair[0][1], 20.);
    }
    let wanted = [bounds[0][0] + 15., bounds[0][1] + 30., 480., 288.];
    let moved = book
        .chart_anchor_at(0, &anchors[0], wanted, 4 * 1024 * 1024)
        .unwrap();
    near(
        book.chart_bounds(0, &[moved], 4 * 1024 * 1024).unwrap()[0],
        wanted,
    );
}
