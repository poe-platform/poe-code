// gog-pie.c, Copyright (C) 2003-2004 Jody Goldberg. GPL-2.0-or-later.
use std::{collections::BTreeMap, f64::consts::PI, iter::FusedIterator};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NegativeMode {
    Skip,
    Absolute,
    White,
}

/// Resolved single-ring pie/doughnut geometry; angles are degrees and span is
/// a percentage of a circle. Separations are fractions of the outer radius.
pub struct PieRequest<'a> {
    pub values: &'a [f64],
    pub negative_mode: NegativeMode,
    pub center: [f64; 2],
    pub radius: f64,
    pub inner_radius: f64,
    pub initial_angle: f64,
    pub span: f64,
    pub separation: f64,
    pub element_separation: Option<&'a BTreeMap<usize, f64>>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PieWedge {
    pub index: usize,
    pub white_fill: bool,
    pub center: [f64; 2],
    pub radius: f64,
    pub inner_radius: f64,
    /// Radians; zero points along the positive x axis.
    pub start_angle: f64,
    pub end_angle: f64,
}

pub struct PieWedges<'a, 'data> {
    request: &'a PieRequest<'data>,
    work: &'a mut usize,
    index: usize,
    scale: f64,
    theta: f64,
}

/// Accumulates the total in reverse data order, then streams wedges without
/// allocating. Dropping the iterator stops work. A budget error is emitted once.
pub fn pie_wedges<'a, 'data>(
    request: &'a PieRequest<'data>,
    work: &'a mut usize,
) -> Result<PieWedges<'a, 'data>, String> {
    super::charge(work)?;
    let mut total = 0.;
    for &value in request.values.iter().rev() {
        super::charge(work)?;
        if value.is_finite() {
            total += if value < 0. {
                if request.negative_mode == NegativeMode::Skip {
                    0.
                } else {
                    -value
                }
            } else {
                value
            };
        }
    }
    Ok(PieWedges {
        request,
        work,
        index: 0,
        scale: 2. * PI / 100. * request.span / total,
        theta: request.initial_angle * PI / 180. - PI / 2.,
    })
}

impl Iterator for PieWedges<'_, '_> {
    type Item = Result<PieWedge, String>;
    fn next(&mut self) -> Option<Self::Item> {
        let r = self.request;
        while self.index < r.values.len() {
            if let Err(error) = super::charge(self.work) {
                self.index = r.values.len();
                return Some(Err(error));
            }
            let index = self.index;
            self.index += 1;
            let mut length = r.values[index] * self.scale;
            let negative = length < 0.;
            if negative {
                if r.negative_mode == NegativeMode::Skip {
                    continue;
                }
                length = -length;
            }
            if !length.is_finite() || length < 1e-3 {
                continue;
            }
            let default_separation = r.radius * r.separation;
            let override_separation = r.element_separation.and_then(|m| m.get(&index));
            let mut center = r.center;
            if default_separation > 0. || override_separation.is_some() {
                let separation =
                    default_separation + override_separation.copied().unwrap_or(0.) * r.radius;
                center[0] += separation * (self.theta + length / 2.).cos();
                center[1] += separation * (self.theta + length / 2.).sin();
            }
            self.theta += length;
            return Some(Ok(PieWedge {
                index,
                white_fill: negative && r.negative_mode == NegativeMode::White,
                center,
                radius: r.radius,
                inner_radius: if r.inner_radius > 0. {
                    r.inner_radius
                } else {
                    0.
                },
                start_angle: self.theta - length,
                end_angle: self.theta,
            }));
        }
        None
    }
}
impl FusedIterator for PieWedges<'_, '_> {}
