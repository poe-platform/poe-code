use safe_bash_rust::commands::spreadsheet::{
    Axis, DrawingAnchor, DrawingCoordinates, DrawingMarker, Spreadsheet,
};
use std::collections::{BTreeMap, BTreeSet};
const LIMIT: usize = 64 * 1024 * 1024;

#[test]
fn sparse_display_axes_share_bounds_and_placement_for_every_anchor_mode() {
    let columns = BTreeMap::from([
        (
            0,
            Axis {
                size: Some(75.),
                ..Default::default()
            },
        ),
        (
            1,
            Axis {
                hidden: true,
                ..Default::default()
            },
        ),
    ]);
    let rows = BTreeMap::from([
        (
            0,
            Axis {
                size: Some(60.),
                ..Default::default()
            },
        ),
        (
            1,
            Axis {
                hidden: true,
                ..Default::default()
            },
        ),
    ]);
    let filtered = BTreeSet::from([2]);
    let layout =
        DrawingCoordinates::new(&columns, &rows, [48., 15.], &filtered, &mut 4096).unwrap();
    let from = DrawingMarker {
        column: 2,
        row: 3,
        column_offset: 2 * 9525,
        row_offset: 3 * 9525,
    };
    let to = DrawingMarker {
        column: 4,
        row: 6,
        column_offset: 0,
        row_offset: 0,
    };
    for (anchor, expected) in [
        (DrawingAnchor::TwoCell { from, to }, [102., 83., 126., 57.]),
        (
            DrawingAnchor::OneCell {
                from,
                width: 480 * 9525,
                height: 288 * 9525,
            },
            [102., 83., 480., 288.],
        ),
        (
            DrawingAnchor::Absolute {
                x: 10 * 9525,
                y: 20 * 9525,
                width: 30 * 9525,
                height: 40 * 9525,
            },
            [10., 20., 30., 40.],
        ),
    ] {
        assert_eq!(layout.bounds(&anchor).unwrap(), expected);
        assert_eq!(layout.anchor_at(&anchor, expected).unwrap(), anchor);
        let wanted = [300., 400., 200., 300.];
        let moved = layout.anchor_at(&anchor, wanted).unwrap();
        assert_eq!(layout.bounds(&moved).unwrap(), wanted);
    }
    let distant = DrawingAnchor::OneCell {
        from: DrawingMarker {
            row: 1_048_575,
            column: 16_383,
            row_offset: 0,
            column_offset: 0,
        },
        width: 9525,
        height: 9525,
    };
    assert_eq!(
        layout.bounds(&distant).unwrap(),
        [16_383. * 64. - 28., 1_048_575. * 20. + 20., 1., 1.]
    );
}

#[test]
fn effective_sizes_control_chart_visibility_without_changing_stored_rows() {
    let book = Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_bar01.xlsx"), LIMIT)
        .unwrap();
    let before = book.to_json();
    let source = &book.sheets[0];
    let mut rows = source.rows.clone();
    rows.entry(0).or_default().size = Some(60.);
    let layout = DrawingCoordinates::new(
        &source.columns,
        &rows,
        [
            source.default_column_width.unwrap_or(48.),
            source.default_row_height.unwrap_or(12.75),
        ],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    let area = [256., 480., 480., 20.];
    assert!(book.render_charts(0, area, LIMIT).unwrap().is_empty());
    let charts = layout.render_charts(&book, 0, area, false, LIMIT).unwrap();
    assert_eq!(charts.len(), 1);
    assert_eq!(charts[0].bounds, [256., 220., 480., 288.]);
    assert!(
        charts[0]
            .svg
            .as_ref()
            .unwrap()
            .contains("data-chart=\"bar\"")
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn layout_construction_rejects_invalid_axes_defaults_and_exhausted_work() {
    for defaults in [[f64::NAN, 15.], [48., f64::INFINITY], [-1., 15.]] {
        assert!(
            DrawingCoordinates::new(
                &BTreeMap::new(),
                &BTreeMap::new(),
                defaults,
                &BTreeSet::new(),
                &mut 4096
            )
            .is_err()
        );
    }
    assert!(
        DrawingCoordinates::new(
            &BTreeMap::new(),
            &BTreeMap::new(),
            [48., 15.],
            &BTreeSet::new(),
            &mut 0
        )
        .is_err()
    );
    assert!(
        DrawingCoordinates::new(
            &BTreeMap::new(),
            &BTreeMap::new(),
            [48., 15.],
            &BTreeSet::from([1_048_576]),
            &mut 4096
        )
        .is_err()
    );
}

#[test]
fn zero_axis_connectors_move_and_resize_without_losing_their_anchor_mode() {
    let layout = DrawingCoordinates::new(
        &BTreeMap::new(),
        &BTreeMap::new(),
        [48., 15.],
        &BTreeSet::new(),
        &mut { LIMIT },
    )
    .unwrap();
    let from = DrawingMarker {
        row: 2,
        column: 3,
        row_offset: 0,
        column_offset: 0,
    };
    for [width, height] in [[180, 0], [0, 120], [0, 0]] {
        let to = DrawingMarker {
            row: 2 + height / 20,
            column: 3 + width / 64,
            row_offset: (height % 20) as i64 * 9525,
            column_offset: (width % 64) as i64 * 9525,
        };
        for anchor in [
            DrawingAnchor::TwoCell { from, to },
            DrawingAnchor::OneCell {
                from,
                width: width as i64 * 9525,
                height: height as i64 * 9525,
            },
            DrawingAnchor::Absolute {
                x: 192 * 9525,
                y: 40 * 9525,
                width: width as i64 * 9525,
                height: height as i64 * 9525,
            },
        ] {
            let before = layout.bounds(&anchor).unwrap();
            assert_eq!(layout.anchor_at(&anchor, before).unwrap(), anchor);
            let moved = layout
                .anchor_at(
                    &anchor,
                    [before[0] + 10., before[1] + 20., before[2], before[3]],
                )
                .unwrap();
            assert_eq!(
                std::mem::discriminant(&moved),
                std::mem::discriminant(&anchor)
            );
            assert_eq!(
                layout.bounds(&moved).unwrap(),
                [before[0] + 10., before[1] + 20., before[2], before[3]]
            );
            let expanded = layout
                .anchor_at(&moved, [before[0] + 10., before[1] + 20., 90., 60.])
                .unwrap();
            assert_eq!(layout.anchor_at(&expanded, before).unwrap(), anchor);
        }
    }
}
