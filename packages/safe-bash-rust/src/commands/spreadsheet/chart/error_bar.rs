// gog-error-bar.c, Copyright (C) 2004 Jean Brefort. GPL-2.0-or-later.
use super::AxisMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorBarKind {
    None,
    Absolute,
    Relative,
    Percent,
}

pub struct ErrorBarData<'a> {
    pub kind: ErrorBarKind,
    pub values: &'a [f64],
    pub positive: &'a [f64],
    /// An empty negative vector inherits the positive errors.
    pub negative: &'a [f64],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ErrorBarBounds {
    pub minus: f64,
    pub plus: f64,
}

/// Error vectors of length one broadcast. Invalid errors use -1 before
/// relative/percent scaling, which may produce a negative-zero sentinel.
pub fn error_bar_bounds(data: &ErrorBarData<'_>, index: usize) -> Option<ErrorBarBounds> {
    let &value = data.values.get(index)?;
    if data.kind == ErrorBarKind::None || !value.is_finite() {
        return None;
    }
    let at = |values: &[f64]| {
        values
            .get(if values.len() == 1 { 0 } else { index })
            .copied()
            .unwrap_or(-1.)
    };
    let mut plus = at(data.positive);
    let mut minus = if data.negative.is_empty() {
        plus
    } else {
        at(data.negative)
    };
    if !minus.is_finite() || minus <= 0. {
        minus = -1.;
    }
    if !plus.is_finite() || plus <= 0. {
        plus = -1.;
    }
    if matches!(data.kind, ErrorBarKind::Relative | ErrorBarKind::Percent) {
        let scale = if data.kind == ErrorBarKind::Relative {
            value.abs()
        } else {
            value.abs() / 100.
        };
        minus *= scale;
        plus *= scale;
    }
    Some(ErrorBarBounds { minus, plus })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorBarDirection {
    Horizontal,
    Vertical,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorBarDisplay {
    None,
    Positive,
    Negative,
    Both,
}

pub struct ErrorBarRequest {
    pub point: [f64; 2],
    pub bounds: ErrorBarBounds,
    pub direction: ErrorBarDirection,
    pub display: ErrorBarDisplay,
    pub x_map: AxisMap,
    pub y_map: AxisMap,
    /// Widths in points, before applying the respective renderer scale.
    pub cap_width: f64,
    pub line_width: f64,
    pub points_to_x: f64,
    pub points_to_y: f64,
}

/// Shaft followed by the enabled positive/negative caps, without clipping.
/// At most three segments are produced, with no heap allocation.
pub fn cartesian_error_bar_segments(
    request: &ErrorBarRequest,
) -> impl Iterator<Item = [[f64; 2]; 2]> {
    let mut segments = [None; 3];
    let [x, y] = request.point;
    let ErrorBarBounds { minus, plus } = request.bounds;
    let start = plus > 0.
        && matches!(
            request.display,
            ErrorBarDisplay::Positive | ErrorBarDisplay::Both
        );
    let end = minus > 0.
        && matches!(
            request.display,
            ErrorBarDisplay::Negative | ErrorBarDisplay::Both
        );
    let horizontal = request.direction == ErrorBarDirection::Horizontal;
    let (map, value) = if horizontal {
        (&request.x_map, x)
    } else {
        (&request.y_map, y)
    };
    if (start || end)
        && request.x_map.accepts(x)
        && request.y_map.accepts(y)
        && (!start || map.accepts(value + plus))
        && (!end || map.accepts(value - minus))
    {
        let x_view = request.x_map.map(x);
        let y_view = request.y_map.map(y);
        let first = map.map(if start { value + plus } else { value });
        let last = map.map(if end { value - minus } else { value });
        segments[0] = Some(if horizontal {
            [[first, y_view], [last, y_view]]
        } else {
            [[x_view, first], [x_view, last]]
        });
        let width = request.cap_width
            * if horizontal {
                request.points_to_y
            } else {
                request.points_to_x
            }
            / 2.;
        let line_width = request.line_width
            * if horizontal {
                request.points_to_x
            } else {
                request.points_to_y
            };
        if 2. * width > line_width {
            let cap = |position| {
                if horizontal {
                    [[position, y_view - width], [position, y_view + width]]
                } else {
                    [[x_view - width, position], [x_view + width, position]]
                }
            };
            if start {
                segments[1] = Some(cap(first));
            }
            if end {
                segments[2] = Some(cap(last));
            }
        }
    }
    segments.into_iter().flatten()
}
