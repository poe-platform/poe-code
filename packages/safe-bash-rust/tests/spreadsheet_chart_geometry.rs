// GOffice 0.10.61 regression cases ported from Poe Code 5fd0eabde0bbf1da394b3e5bab9950cbf45a2792:
// packages/spreadsheet-engine/src/rendering/chart/{axis,pie,line,line-independent,layout,
// marker,error-bar,error-bar-independent}.test.ts.
// GPL-2.0-or-later; see ../LICENSE.GNUMERIC and spreadsheet/chart/NOTICE.md.
use safe_bash_rust::commands::spreadsheet::chart::*;
use std::{collections::BTreeMap, f64::consts::PI};

fn near(actual: f64, expected: f64, tolerance: f64) {
    assert!(
        (actual - expected).abs() <= tolerance,
        "{actual:?} != {expected:?}"
    );
}

fn axis(scale: AxisScale, minimum: f64, maximum: f64, offset: f64, length: f64) -> AxisRequest {
    AxisRequest {
        scale,
        minimum,
        maximum,
        offset,
        length,
        inverted: false,
        circular: false,
        span: [0., 1.],
    }
}

#[test]
fn axis_invalid_circular_bounds_retain_infinite_length_intercepts() {
    for (scale, inverse) in [(AxisScale::Category, 0.), (AxisScale::Logarithmic, 1.)] {
        let map = AxisMap::new(AxisRequest {
            circular: true,
            ..axis(scale, 3., 3., 7., f64::INFINITY)
        });
        assert!(!map.valid());
        assert_eq!(map.inverse(50.), inverse);
    }
}

#[test]
fn category_inverse_keeps_nonfinite_values_signed_zero_and_even_rounding() {
    let map = AxisMap::new(axis(AxisScale::Category, 0., 1., 0., 1.));
    assert_eq!(map.inverse(f64::INFINITY), f64::INFINITY);
    assert_eq!(map.inverse(f64::NEG_INFINITY), f64::NEG_INFINITY);
    assert!(map.inverse(f64::NAN).is_nan());
    assert_eq!(map.inverse(-0.5).to_bits(), (-0_f64).to_bits());
    assert_eq!(map.inverse(-1.5), -2.);
    assert_eq!(map.inverse(-2.5), -2.);
    assert!(!map.accepts(f64::INFINITY));
    assert!(!map.accepts(f64::NAN));
    let map = AxisMap::new(axis(AxisScale::Category, 1., 5., 10., 80.));
    assert_eq!(map.map(1.), 10.);
    assert_eq!(map.baseline(), -10.);
    assert_eq!(map.map(2.), 30.);
    assert_eq!(map.inverse(40.), 2.);
    assert_eq!(map.inverse(60.), 4.);
}

#[test]
fn normalized_inversion_does_not_change_value_admission() {
    for scale in [
        AxisScale::Linear,
        AxisScale::Category,
        AxisScale::Logarithmic,
    ] {
        let map = AxisMap::new(AxisRequest {
            inverted: true,
            ..axis(scale, 1., 9., 0., 80.)
        });
        assert_eq!(map.normalized(1.), 1.);
        assert_eq!(map.normalized(9.), 0.);
        assert_eq!(map.accepts(-1.), scale != AxisScale::Logarithmic);
        assert!(!map.accepts(f64::NAN));
    }
}

#[test]
fn spans_are_applied_before_inversion_and_ignored_for_circular_axes() {
    let map = AxisMap::new(AxisRequest {
        inverted: true,
        span: [0.25, 0.75],
        ..axis(AxisScale::Linear, -2., 6., 100., -80.)
    });
    assert_eq!(map.map(-2.), 40.);
    assert_eq!(map.map(6.), 80.);
    assert_eq!(map.normalized(-2.), 1.);
    assert_eq!(map.derivative(2.), 5.);
    assert_eq!(map.baseline(), 50.);
    assert_eq!(map.inverse(50.), 0.);
    let map = AxisMap::new(AxisRequest {
        circular: true,
        span: [0.25, 0.75],
        ..axis(AxisScale::Linear, 0., 360., 0., 2. * PI)
    });
    assert_eq!(map.map(360.), 2. * PI);
}

#[test]
fn logarithmic_fallbacks_sentinels_and_unclamped_values() {
    let map = AxisMap::new(AxisRequest {
        inverted: true,
        ..axis(AxisScale::Logarithmic, -1., 100., 20., 60.)
    });
    assert!(!map.valid());
    assert_eq!(map.map(0.), -f64::MAX);
    assert_eq!(map.map(-1.), -f64::MAX);
    assert!(map.map(f64::NAN).is_nan());
    assert!(map.derivative(0.).is_nan());
    assert!(!map.accepts(0.));
    assert_eq!(map.bounds()[0], 1.);
    near(map.bounds()[1], 10., 1e-14);
    assert_eq!(map.baseline(), 80.);
    let map = AxisMap::new(axis(AxisScale::Logarithmic, 1., 100., 10., 80.));
    assert!(map.valid());
    assert_eq!(map.map(0.), f64::MAX);
    near(map.map(10.), 50., 1e-13);
    near(map.inverse(50.), 10., 1e-13);
    near(map.map(1000.), 130., 1e-12);
    near(map.derivative(10.), 80. / 100_f64.ln() / 10., 1e-14);
}

#[test]
fn invalid_linear_bounds_remain_invalid_after_fallback() {
    for (minimum, maximum) in [(3., 3.), (f64::INFINITY, 4.), (f64::NAN, 4.), (4., 3.)] {
        let map = AxisMap::new(axis(AxisScale::Linear, minimum, maximum, 7., 9.));
        assert!(!map.valid());
        assert_eq!(map.bounds(), [0., 1.]);
        assert_eq!(map.map(0.5), 11.5);
    }
}

fn pie(values: &[f64]) -> PieRequest<'_> {
    PieRequest {
        values,
        negative_mode: NegativeMode::White,
        center: [10., 20.],
        radius: 8.,
        inner_radius: 2.,
        initial_angle: 0.,
        span: 100.,
        separation: 0.,
        element_separation: None,
    }
}

fn wedges(request: &PieRequest<'_>, mut work: usize) -> Vec<PieWedge> {
    pie_wedges(request, &mut work)
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
// Captured native expression order differs from the rounded PI/2 constant.
#[allow(clippy::approx_constant)]
fn pie_indices_negative_modes_and_native_expression_order() {
    let values = [1., -1., f64::NAN, 0.];
    let request = pie(&values);
    let result = wedges(&request, 100);
    assert_eq!(
        result
            .iter()
            .map(|w| (w.index, w.white_fill))
            .collect::<Vec<_>>(),
        [(0, false), (1, true)]
    );
    assert_eq!(result[0].start_angle, -PI / 2.);
    assert_eq!(result[0].end_angle, 1.570796326794897);
    assert_eq!(result[1].end_angle, 4.712388980384691);
    assert_eq!(result[0].inner_radius, 2.);
    let result = wedges(
        &PieRequest {
            negative_mode: NegativeMode::Skip,
            ..request
        },
        100,
    );
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].end_angle, 4.712388980384691);
    let result = wedges(
        &PieRequest {
            negative_mode: NegativeMode::Absolute,
            ..pie(&values)
        },
        100,
    );
    assert_eq!(result.len(), 2);
    assert!(result.iter().all(|w| !w.white_fill));
}

#[test]
fn pie_skips_tiny_slices_without_advancing_and_retains_overrides() {
    let result = wedges(
        &PieRequest {
            separation: 0.25,
            ..pie(&[1e-6, 1.])
        },
        100,
    );
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].index, 1);
    near(result[0].start_angle, -PI / 2., 1e-14);
    near(result[0].center[1], 22., 1e-10);
    let value = 0.001 / (2. * PI / 100. * 100.);
    let overrides = BTreeMap::from([(0, 99.), (1, -0.25)]);
    let result = wedges(
        &PieRequest {
            element_separation: Some(&overrides),
            ..pie(&[f64::NAN, value, 1. - value])
        },
        100,
    );
    assert_eq!(result.iter().map(|w| w.index).collect::<Vec<_>>(), [1, 2]);
    assert_eq!(result[0].end_angle, -PI / 2. + 0.001);
    near(result[0].center[1], 21.999999750000004, 1e-13);
    assert_eq!(result[1].center, [10., 20.]);
}

#[test]
fn pie_totals_use_reverse_order_and_ignore_overflowed_and_nonfinite_totals() {
    let result = wedges(&pie(&[1e16, 1., 1.]), 100);
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].end_angle, 4.712388980384689);
    assert!(wedges(&pie(&[f64::MAX, f64::MAX]), 100).is_empty());
    assert!(wedges(&pie(&[f64::INFINITY, f64::NEG_INFINITY, f64::NAN, 0.]), 100).is_empty());
}

#[test]
fn pie_charges_two_passes_even_when_no_wedge_can_be_drawn() {
    assert!(pie_wedges(&pie(&[0., 0., 0.]), &mut 2).is_err());
    let request = pie(&[1.]);
    assert_eq!(wedges(&request, 3).len(), 1);
    let mut work = 2;
    let mut iter = pie_wedges(&request, &mut work).unwrap();
    assert!(iter.next().unwrap().is_err());
    assert!(iter.next().is_none());
    assert!(iter.next().is_none());
    let mut work = 3;
    let mut iter = pie_wedges(&request, &mut work).unwrap();
    assert!(iter.next().unwrap().is_ok());
    assert!(iter.next().is_none());
    assert!(iter.next().is_none());
    assert_eq!(work, 0);
}

fn series<'a>(x: Option<&'a [f64]>, y: Option<&'a [f64]>, count: usize) -> SeriesRequest<'a> {
    SeriesRequest {
        count,
        x,
        y,
        x_map: AxisMap::new(axis(AxisScale::Linear, 0., 10., 0., 100.)),
        y_map: AxisMap::new(axis(AxisScale::Linear, 0., 10., 100., -100.)),
        interpolation: Interpolation::Linear,
        skip_invalid: false,
    }
}

fn path(request: &SeriesRequest<'_>, mut work: usize) -> Vec<PathCommand> {
    cartesian_series_path(request, &mut work)
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn lines_break_or_skip_missing_points_and_use_one_based_categories() {
    let values = [2., f64::NAN, 4.];
    let request = series(None, Some(&values), 3);
    assert_eq!(
        path(&request, 3),
        [PathCommand::Move([10., 80.]), PathCommand::Move([30., 60.])]
    );
    assert_eq!(
        path(
            &SeriesRequest {
                skip_invalid: true,
                ..request
            },
            3
        ),
        [PathCommand::Move([10., 80.]), PathCommand::Line([30., 60.])]
    );
    assert_eq!(
        path(&series(None, None, 2), 2),
        [PathCommand::Move([10., 90.]), PathCommand::Line([20., 80.])]
    );
}

#[test]
fn logarithmic_step_centers_use_view_coordinates() {
    let request = SeriesRequest {
        x_map: AxisMap::new(axis(AxisScale::Logarithmic, 1., 100., 0., 100.)),
        interpolation: Interpolation::StepCenterX,
        ..series(Some(&[1., 100.]), Some(&[2., 4.]), 2)
    };
    assert_eq!(
        path(&request, 2),
        [
            PathCommand::Move([0., 80.]),
            PathCommand::Line([49.99999999999999, 80.]),
            PathCommand::Line([49.99999999999999, 60.]),
            PathCommand::Line([99.99999999999999, 60.])
        ]
    );
    let request = SeriesRequest {
        x: Some(&[1., 0., 100.]),
        y: Some(&[2., 3., 4.]),
        count: 3,
        interpolation: Interpolation::Linear,
        ..request
    };
    assert_eq!(
        path(&request, 3),
        [
            PathCommand::Move([0., 80.]),
            PathCommand::Move([99.99999999999999, 60.])
        ]
    );
}

#[test]
fn every_step_interpolation_preserves_source_order_on_reversed_axes() {
    let map = AxisMap::new(axis(AxisScale::Linear, 0., 10., 10., -20.));
    for (interpolation, middle) in [
        (Interpolation::Linear, vec![]),
        (Interpolation::StepStart, vec![[2., 6.]]),
        (Interpolation::StepEnd, vec![[8., -6.]]),
        (Interpolation::StepCenterX, vec![[5., 6.], [5., -6.]]),
        (Interpolation::StepCenterY, vec![[8., 0.], [2., 0.]]),
    ] {
        let request = SeriesRequest {
            x_map: map,
            y_map: map,
            interpolation,
            ..series(Some(&[1., 4.]), Some(&[2., 8.]), 2)
        };
        let expected: Vec<_> = std::iter::once(PathCommand::Move([8., 6.]))
            .chain(middle.into_iter().map(PathCommand::Line))
            .chain([PathCommand::Line([2., -6.])])
            .collect();
        assert_eq!(path(&request, 2), expected);
        // Dropping at any command boundary cancels immediately, without reading
        // later data or allocating the rest of the path.
        for boundary in 0..=expected.len() {
            let mut work = 2;
            let actual: Vec<_> = cartesian_series_path(&request, &mut work)
                .take(boundary)
                .collect::<Result<_, _>>()
                .unwrap();
            assert_eq!(actual, expected[..boundary]);
            assert_eq!(
                work,
                if boundary == 0 {
                    2
                } else if boundary == 1 {
                    1
                } else {
                    0
                }
            );
        }
    }
}

#[test]
fn line_limits_charge_missing_points_and_fuse_after_failure() {
    assert!(path(&series(None, None, 0), 0).is_empty());
    let request = series(Some(&[]), Some(&[]), 3);
    let mut work = 2;
    let mut iter = cartesian_series_path(&request, &mut work);
    assert!(iter.next().unwrap().is_err());
    assert!(iter.next().is_none());
    assert!(iter.next().is_none());
    let request = SeriesRequest {
        skip_invalid: true,
        ..series(Some(&[1., f64::NAN, 4.]), Some(&[2., 3., 8.]), 4)
    };
    assert_eq!(
        path(&request, 4),
        [PathCommand::Move([10., 80.]), PathCommand::Line([40., 20.])]
    );
}

#[test]
fn lines_reject_both_finite_maximum_sentinels() {
    for sentinel in [f64::MAX, -f64::MAX, f64::INFINITY, f64::NAN] {
        let values = [1., sentinel, 4.];
        let request = SeriesRequest {
            x_map: AxisMap::new(axis(AxisScale::Linear, 0., 1., 0., 1.)),
            ..series(Some(&values), Some(&[2., 3., 8.]), 3)
        };
        assert_eq!(
            path(&request, 3),
            [PathCommand::Move([1., 80.]), PathCommand::Move([4., 20.])]
        );
    }
}

fn rectangle(width: f64, height: f64, angle: f64) -> OrientedRectangle {
    OrientedRectangle {
        center: [0., 0.],
        width,
        height,
        angle,
    }
}

#[test]
fn rotated_bounds_are_centered() {
    let bounds = oriented_bounds(OrientedRectangle {
        center: [20., 30.],
        ..rectangle(8., 4., PI / 4.)
    });
    near(bounds.width, 12. / 2_f64.sqrt(), 1e-14);
    near(bounds.height, 12. / 2_f64.sqrt(), 1e-14);
    near(bounds.x, 20. - bounds.width / 2., 1e-14);
    near(bounds.y, 30. - bounds.height / 2., 1e-14);
}

#[test]
fn label_anchors_ignore_input_center_and_use_projection_ties() {
    let source = OrientedRectangle {
        center: [100., 200.],
        ..rectangle(10., 4., 0.)
    };
    let (position, anchor) = position_label(source, 0., 3., LabelSide::Left, None);
    assert_eq!(position.center, [0., -5.]);
    assert_eq!(anchor, LabelAnchor::TopBottom);
    let (position, anchor) = position_label(source, 0., 3., LabelSide::Right, None);
    near(position.center[0], 0., 1e-14);
    assert_eq!(position.center[1], 5.);
    assert_eq!(anchor, LabelAnchor::TopBottom);
    assert_eq!(
        position_label(rectangle(0., 0., 0.), 0., 0., LabelSide::Left, None).1,
        LabelAnchor::LeftRight
    );
    assert_eq!(
        position_label(
            source,
            0.,
            3.,
            LabelSide::Left,
            Some(LabelAnchor::LeftRight)
        )
        .0
        .center,
        [-5., -5.]
    );
}

#[test]
fn label_placement_is_covariant_under_shared_rotation() {
    for angle in [-2.7_f64, -0.75, 0.3, 2.2] {
        for side in [LabelSide::Left, LabelSide::Right] {
            for anchor in [LabelAnchor::TopBottom, LabelAnchor::LeftRight] {
                let (original, _) =
                    position_label(rectangle(10., 4., 0.), 0., -3., side, Some(anchor));
                let (rotated, actual_anchor) =
                    position_label(rectangle(10., 4., angle), angle, -3., side, Some(anchor));
                assert_eq!(actual_anchor, anchor);
                let [x, y] = original.center;
                near(rotated.center[0], x * angle.cos() - y * angle.sin(), 1e-13);
                near(rotated.center[1], x * angle.sin() + y * angle.cos(), 1e-13);
            }
        }
    }
}

#[test]
fn labels_retain_signed_dimensions_and_flip_negative_projections() {
    let source = rectangle(-10., -4., 0.);
    assert_eq!(
        position_label(source, 0., 3., LabelSide::Left, None)
            .0
            .center,
        [0., -1.]
    );
    assert_eq!(
        position_label(
            source,
            0.,
            3.,
            LabelSide::Left,
            Some(LabelAnchor::LeftRight)
        )
        .0
        .center,
        [5., -5.]
    );
    let (top, _) = position_label(
        rectangle(10., 4., PI),
        0.,
        3.,
        LabelSide::Left,
        Some(LabelAnchor::TopBottom),
    );
    near(top.center[0], 0., 1e-14);
    near(top.center[1], -5., 1e-14);
    let (left, _) = position_label(
        rectangle(10., 4., -PI / 2.),
        0.,
        3.,
        LabelSide::Left,
        Some(LabelAnchor::LeftRight),
    );
    near(left.center[0], 0., 1e-14);
    near(left.center[1], -8., 1e-14);
}

#[test]
fn label_overlap_keeps_touching_edges_and_rotated_separating_axes() {
    let source = rectangle(4., 2., 0.);
    assert!(rectangles_overlap(
        source,
        OrientedRectangle {
            center: [4., 0.],
            ..source
        }
    ));
    assert!(!rectangles_overlap(
        source,
        OrientedRectangle {
            center: [4.001, 0.],
            ..source
        }
    ));
    assert!(!rectangles_overlap(
        source,
        OrientedRectangle {
            center: [0., 3.1],
            angle: PI / 2.,
            ..source
        }
    ));
    assert!(rectangles_overlap(
        source,
        OrientedRectangle {
            center: [0., 2.9],
            angle: PI / 2.,
            ..source
        }
    ));
}

#[test]
fn label_overlap_avoids_overflow_underflow_and_boundary_reassociation() {
    let large = rectangle(4e200, 4e200, 0.);
    assert!(rectangles_overlap(
        large,
        OrientedRectangle {
            center: [1e200, 0.],
            ..large
        }
    ));
    let small = rectangle(1e-200, 1e-200, 0.);
    assert!(!rectangles_overlap(
        small,
        OrientedRectangle {
            center: [2e-200, 0.],
            ..small
        }
    ));
    assert!(rectangles_overlap(
        rectangle(5.759409982711077, 100., 0.),
        OrientedRectangle {
            center: [10.167900002690219, 0.],
            ..rectangle(6.622831611894071, 13.510147435590625, 0.864475782494992)
        }
    ));
}

#[test]
fn error_bounds_broadcast_inherit_and_keep_each_invalid_sign_independent() {
    let data = ErrorBarData {
        kind: ErrorBarKind::Absolute,
        values: &[10., -20.],
        positive: &[3.],
        negative: &[],
    };
    assert_eq!(
        error_bar_bounds(&data, 1),
        Some(ErrorBarBounds {
            minus: 3.,
            plus: 3.
        })
    );
    assert_eq!(
        error_bar_bounds(
            &ErrorBarData {
                negative: &[1., 0.],
                ..data
            },
            1
        ),
        Some(ErrorBarBounds {
            minus: -1.,
            plus: 3.
        })
    );
    assert_eq!(
        error_bar_bounds(
            &ErrorBarData {
                values: &[1., 2., 3.],
                positive: &[4., 5.],
                negative: &[6.],
                ..data
            },
            2
        ),
        Some(ErrorBarBounds {
            minus: 6.,
            plus: -1.
        })
    );
    for invalid in [0., -0., -2., f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert_eq!(
            error_bar_bounds(
                &ErrorBarData {
                    values: &[1.],
                    positive: &[invalid],
                    negative: &[6.],
                    ..data
                },
                0
            ),
            Some(ErrorBarBounds {
                minus: 6.,
                plus: -1.
            })
        );
    }
    for values in [&[][..], &[f64::NAN], &[f64::INFINITY], &[f64::NEG_INFINITY]] {
        assert_eq!(error_bar_bounds(&ErrorBarData { values, ..data }, 0), None);
    }
    assert_eq!(
        error_bar_bounds(
            &ErrorBarData {
                kind: ErrorBarKind::None,
                ..data
            },
            0
        ),
        None
    );
    assert_eq!(error_bar_bounds(&data, usize::MAX), None);
}

#[test]
fn error_bounds_preserve_sentinel_scaling_signed_zero_and_overflow() {
    let data = ErrorBarData {
        kind: ErrorBarKind::Percent,
        values: &[-20.],
        positive: &[10.],
        negative: &[f64::NAN],
    };
    assert_eq!(
        error_bar_bounds(&data, 0),
        Some(ErrorBarBounds {
            minus: -0.2,
            plus: 2.
        })
    );
    for kind in [ErrorBarKind::Relative, ErrorBarKind::Percent] {
        let bounds = error_bar_bounds(
            &ErrorBarData {
                kind,
                values: &[-0.],
                positive: &[0.],
                ..data
            },
            0,
        )
        .unwrap();
        assert_eq!(bounds.minus.to_bits(), (-0_f64).to_bits());
        assert_eq!(bounds.plus.to_bits(), (-0_f64).to_bits());
    }
    let bounds = error_bar_bounds(
        &ErrorBarData {
            kind: ErrorBarKind::Relative,
            values: &[f64::MAX],
            positive: &[2.],
            negative: &[],
        },
        0,
    )
    .unwrap();
    assert_eq!(
        bounds,
        ErrorBarBounds {
            minus: f64::INFINITY,
            plus: f64::INFINITY
        }
    );
}

fn error_bar() -> ErrorBarRequest {
    ErrorBarRequest {
        point: [5., 5.],
        bounds: ErrorBarBounds {
            minus: 1.,
            plus: 2.,
        },
        direction: ErrorBarDirection::Vertical,
        display: ErrorBarDisplay::Both,
        x_map: AxisMap::new(axis(AxisScale::Linear, 0., 10., 0., 100.)),
        y_map: AxisMap::new(axis(AxisScale::Linear, 0., 10., 100., -100.)),
        cap_width: 6.,
        line_width: 1.,
        points_to_x: 2.,
        points_to_y: 3.,
    }
}

fn segments(request: &ErrorBarRequest) -> Vec<[[f64; 2]; 2]> {
    cartesian_error_bar_segments(request).collect()
}

#[test]
fn error_bar_shaft_and_caps_keep_anisotropic_scaling_and_order() {
    assert_eq!(
        segments(&error_bar()),
        [
            [[50., 30.], [50., 60.]],
            [[44., 30.], [56., 30.]],
            [[44., 60.], [56., 60.]]
        ]
    );
    assert_eq!(
        segments(&ErrorBarRequest {
            display: ErrorBarDisplay::Positive,
            cap_width: 3.,
            line_width: 2.,
            ..error_bar()
        }),
        [[[50., 30.], [50., 50.]]]
    );
    let horizontal = ErrorBarRequest {
        point: [2., 3.],
        bounds: ErrorBarBounds {
            minus: 3.,
            plus: 5.,
        },
        direction: ErrorBarDirection::Horizontal,
        x_map: AxisMap::new(AxisRequest {
            inverted: true,
            ..axis(AxisScale::Linear, -10., 10., 200., 80.)
        }),
        y_map: AxisMap::new(axis(AxisScale::Linear, 0., 10., 20., 100.)),
        cap_width: 4.,
        line_width: 1.,
        points_to_x: 8.,
        points_to_y: 3.,
        ..error_bar()
    };
    assert_eq!(
        segments(&horizontal),
        [
            [[212., 50.], [244., 50.]],
            [[212., 44.], [212., 56.]],
            [[244., 44.], [244., 56.]]
        ]
    );
    assert_eq!(
        segments(&ErrorBarRequest {
            line_width: 1.5,
            ..horizontal
        }),
        [[[212., 50.], [244., 50.]]]
    );
    assert_eq!(
        segments(&ErrorBarRequest {
            display: ErrorBarDisplay::Positive,
            bounds: ErrorBarBounds {
                minus: 3.,
                plus: 20.
            },
            ..horizontal
        }),
        [[[152., 50.], [232., 50.]], [[152., 44.], [152., 56.]]]
    );
    assert_eq!(
        segments(&ErrorBarRequest {
            display: ErrorBarDisplay::Negative,
            ..horizontal
        }),
        [[[232., 50.], [244., 50.]], [[244., 44.], [244., 56.]]]
    );
}

#[test]
fn error_bar_validates_only_enabled_endpoints_but_always_validates_center() {
    let request = ErrorBarRequest {
        y_map: AxisMap::new(axis(AxisScale::Logarithmic, 1., 100., 0., 100.)),
        bounds: ErrorBarBounds {
            minus: 5.,
            plus: 2.,
        },
        ..error_bar()
    };
    assert!(segments(&request).is_empty());
    assert_eq!(
        segments(&ErrorBarRequest {
            display: ErrorBarDisplay::Positive,
            ..request
        })
        .len(),
        2
    );
    assert!(
        segments(&ErrorBarRequest {
            display: ErrorBarDisplay::None,
            ..request
        })
        .is_empty()
    );
    for invalid in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        for point in [[invalid, 5.], [5., invalid]] {
            assert!(
                segments(&ErrorBarRequest {
                    point,
                    ..error_bar()
                })
                .is_empty()
            );
        }
    }
    let request = ErrorBarRequest {
        point: [f64::MAX, 5.],
        direction: ErrorBarDirection::Horizontal,
        bounds: ErrorBarBounds {
            minus: 1.,
            plus: f64::MAX,
        },
        ..error_bar()
    };
    assert!(segments(&request).is_empty());
    assert_eq!(
        segments(&ErrorBarRequest {
            display: ErrorBarDisplay::Negative,
            ..request
        })
        .len(),
        2
    );
}

#[test]
fn marker_normalized_paths_retain_all_native_commands_and_fill_shapes() {
    for (name, expected) in [
        ("none", ""),
        ("square", "M,-1,-1 L,-1,1 L,1,1 L,1,-1 Z"),
        ("diamond", "M,0,-1 L,1,0 L,0,1 L,-1,0 Z"),
        ("triangle-down", "M,-1,-1 L,1,-1 L,0,1 Z"),
        ("triangle-up", "M,0,-1 L,1,1 L,-1,1 Z"),
        ("triangle-right", "M,-1,-1 L,1,0 L,-1,1 Z"),
        ("triangle-left", "M,1,-1 L,-1,0 L,1,1 Z"),
        (
            "circle",
            "M,1,0 C,1,0.56,0.56,1,0,1 C,-0.56,1,-1,0.56,-1,0 C,-1,-0.56,-0.56,-1,0,-1 C,0.56,-1,1,-0.56,1,0 L,1,0 Z",
        ),
        ("x", "M,1,1 L,-1,-1 M,1,-1 L,-1,1"),
        ("cross", "M,1,0 L,-1,0 M,0,1 L,0,-1"),
        (
            "asterisk",
            "M,0.7,0.7 L,-0.7,-0.7 M,0.7,-0.7 L,-0.7,0.7 M,1,0 L,-1,0 M,0,1 L,0,-1",
        ),
        ("bar", "M,-1,-0.2 L,1,-0.2 L,1,0.2 L,-1,0.2 Z"),
        ("half-bar", "M,0,-0.2 L,1,-0.2 L,1,0.2 L,0,0.2 Z"),
        ("butterfly", "M,-1,-1 L,-1,1 L,0,0 L,1,1 L,1,-1 L,0,0 Z"),
        ("hourglass", "M,-1,-1 L,1,-1 L,0,0 L,1,1 L,-1,1 L,0,0 Z"),
        ("lefthalf-bar", "M,0,-0.2 L,-1,-0.2 L,-1,0.2 L,0,0.2 Z"),
    ] {
        let geometry = marker_geometry(name, 2, [0., 0.], 1.);
        assert_eq!(geometry.shape, name);
        let commands: Vec<_> = geometry
            .outline
            .iter()
            .map(|command| match command {
                MarkerCommand::Move([x, y]) => format!("M,{x},{y}"),
                MarkerCommand::Line([x, y]) => format!("L,{x},{y}"),
                MarkerCommand::Cubic([[a, b], [c, d], [x, y]]) => {
                    format!("C,{a},{b},{c},{d},{x},{y}")
                }
                MarkerCommand::Close => "Z".into(),
            })
            .collect();
        assert_eq!(commands.join(" "), expected);
        let crossed = ["x", "cross", "asterisk"].contains(&name);
        assert_eq!(geometry.closed, !crossed);
        assert_eq!(
            geometry.fill,
            if crossed {
                marker_geometry("square", 2, [0., 0.], 1.).outline
            } else {
                geometry.outline
            }
        );
    }
}

#[test]
fn markers_use_ascii_names_and_independently_owned_fill_and_outline() {
    let mut square = marker_geometry("SQUARE", 5, [10., 20.], 2.);
    assert_eq!(square.shape, "square");
    assert!(square.closed);
    assert_eq!(square.stroke_width, 1.);
    let expected = [
        MarkerCommand::Move([5., 15.]),
        MarkerCommand::Line([5., 25.]),
        MarkerCommand::Line([15., 25.]),
        MarkerCommand::Line([15., 15.]),
        MarkerCommand::Close,
    ];
    assert_eq!(square.outline, expected);
    assert_eq!(square.fill, expected);
    square.outline[0] = MarkerCommand::Move([99., 99.]);
    assert_eq!(square.fill, expected);
    assert_eq!(
        marker_geometry("square", 5, [10., 20.], 2.).outline,
        expected
    );
    assert_eq!(
        marker_geometry("TrIaNgLe-RiGhT", 2, [0., 0.], 1.).shape,
        "triangle-right"
    );
    for name in [
        "ſquare",
        " square",
        "square ",
        "__proto__",
        "constructor",
        "toString",
        "left-half-bar",
        "unknown",
        &"invalid".repeat(1000),
    ] {
        let geometry = marker_geometry(name, 5, [0., 0.], 1.);
        assert_eq!(geometry.shape, "none");
        assert!(geometry.outline.is_empty());
        assert!(geometry.fill.is_empty());
    }
}

#[test]
fn marker_controls_scale_independently_and_reflect_negative_scales() {
    let circle = marker_geometry("circle", 3, [7., 11.], -2.);
    assert_eq!(
        circle.outline[1],
        MarkerCommand::Cubic([[4., 9.32], [5.32, 8.], [7., 8.]])
    );
    assert_eq!(circle.stroke_width, 0.6000000000000001);
    let zero = marker_geometry("cross", 0, [7., 11.], 3.);
    assert_eq!(
        zero.outline,
        [
            MarkerCommand::Move([7., 11.]),
            MarkerCommand::Line([7., 11.]),
            MarkerCommand::Move([7., 11.]),
            MarkerCommand::Line([7., 11.])
        ]
    );
    assert_eq!(zero.stroke_width, 0.);
}
