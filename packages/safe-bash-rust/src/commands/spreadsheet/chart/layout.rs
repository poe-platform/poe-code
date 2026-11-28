// go-geometry.c, Copyright (C) 2005 Emmanuel Pacaud. GPL-2.0-or-later.
use std::f64::consts::PI;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OrientedRectangle {
    pub center: [f64; 2],
    pub width: f64,
    pub height: f64,
    /// Radians.
    pub angle: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rectangle {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LabelAnchor {
    TopBottom,
    LeftRight,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LabelSide {
    Left,
    Right,
}

/// Positions a measured label relative to a tick at the origin. An absent
/// anchor selects the nearest box edge; the incoming center is ignored.
pub fn position_label(
    mut rect: OrientedRectangle,
    mut axis_angle: f64,
    mut offset: f64,
    side: LabelSide,
    anchor: Option<LabelAnchor>,
) -> (OrientedRectangle, LabelAnchor) {
    if side == LabelSide::Right {
        axis_angle += PI;
    }
    let s = (rect.angle - axis_angle).sin();
    let c = (rect.angle - axis_angle).cos();
    let dt = (rect.width * s / 2.).abs();
    let ds = (rect.height * c / 2.).abs();
    let resolved = anchor.unwrap_or(if dt < ds {
        LabelAnchor::TopBottom
    } else {
        LabelAnchor::LeftRight
    });
    let (mut x, mut y);
    if resolved == LabelAnchor::TopBottom {
        offset += dt;
        x = rect.height * rect.angle.sin() / 2.;
        y = -rect.height * rect.angle.cos() / 2.;
        if c < 0. {
            x = -x;
            y = -y;
        }
    } else {
        offset += ds;
        x = -rect.width * rect.angle.cos() / 2.;
        y = -rect.width * rect.angle.sin() / 2.;
        if s < 0. {
            x = -x;
            y = -y;
        }
    }
    x += offset * axis_angle.sin();
    y += offset * -axis_angle.cos();
    rect.center = [x, y];
    (rect, resolved)
}

pub fn oriented_bounds(rect: OrientedRectangle) -> Rectangle {
    let c = rect.angle.cos();
    let s = rect.angle.sin();
    let width = (rect.width * c).abs() + (rect.height * s).abs();
    let height = (rect.width * s).abs() + (rect.height * c).abs();
    Rectangle {
        x: rect.center[0] - width / 2.,
        y: rect.center[1] - height / 2.,
        width,
        height,
    }
}

pub fn rectangles_overlap(first: OrientedRectangle, second: OrientedRectangle) -> bool {
    let c = (second.angle - first.angle).cos().abs();
    let s = (second.angle - first.angle).sin().abs();
    let dx = second.center[0] - first.center[0];
    let dy = second.center[1] - first.center[1];
    // Preserve native polar evaluation order and grouping at touching edges.
    let distance = dx.hypot(dy);
    let angle = dy.atan2(dx);
    let a00 = (first.width / 2.).abs();
    let a01 = (first.height / 2.).abs();
    let a10 = (second.width / 2.).abs();
    let a11 = (second.height / 2.).abs();
    if (distance * (angle - first.angle).cos()).abs() > a00 + (a10 * c + a11 * s) {
        return false;
    }
    if (distance * (angle - first.angle).sin()).abs() > a01 + (a10 * s + a11 * c) {
        return false;
    }
    if (distance * (second.angle - angle).cos()).abs() > a00 * c + a01 * s + a10 {
        return false;
    }
    if (distance * (second.angle - angle).sin()).abs() > a00 * s + a01 * c + a11 {
        return false;
    }
    true
}
