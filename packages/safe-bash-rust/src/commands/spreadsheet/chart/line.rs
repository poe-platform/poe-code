// gog-chart-map.c, Copyright (C) 2006-2007 Emmanuel Pacaud. GPL-2.0-or-later.
use super::AxisMap;
use std::iter::FusedIterator;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Interpolation {
    Linear,
    StepStart,
    StepEnd,
    StepCenterX,
    StepCenterY,
}

pub struct SeriesRequest<'a> {
    pub count: usize,
    /// Missing vectors use one-based indices. Missing slots are invalid points.
    pub x: Option<&'a [f64]>,
    pub y: Option<&'a [f64]>,
    pub x_map: AxisMap,
    pub y_map: AxisMap,
    pub interpolation: Interpolation,
    /// Connect over invalid points rather than starting a new subpath.
    pub skip_invalid: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PathCommand {
    Move([f64; 2]),
    Line([f64; 2]),
}

pub struct SeriesPath<'a, 'data> {
    request: &'a SeriesRequest<'data>,
    work: &'a mut usize,
    index: usize,
    last: Option<[f64; 2]>,
    pending: [Option<PathCommand>; 2],
}

/// Streams straight/step commands with constant auxiliary memory. Step joins
/// are sharp; paint, clipping and fill closure are separate renderer operations.
/// Dropping this iterator cancels immediately, including between step commands.
pub fn cartesian_series_path<'a, 'data>(
    request: &'a SeriesRequest<'data>,
    work: &'a mut usize,
) -> SeriesPath<'a, 'data> {
    SeriesPath {
        request,
        work,
        index: 0,
        last: None,
        pending: [None; 2],
    }
}

impl Iterator for SeriesPath<'_, '_> {
    type Item = Result<PathCommand, String>;
    fn next(&mut self) -> Option<Self::Item> {
        if let Some(command) = self.pending[0].take() {
            self.pending[0] = self.pending[1].take();
            return Some(Ok(command));
        }
        let r = self.request;
        while self.index < r.count {
            if let Err(error) = super::charge(self.work) {
                self.index = r.count;
                return Some(Err(error));
            }
            let index = self.index;
            self.index += 1;
            let value = |data: Option<&[f64]>| {
                data.map_or(index as f64 + 1., |data| {
                    data.get(index).copied().unwrap_or(f64::NAN)
                })
            };
            let x = r.x_map.map(value(r.x));
            let y = r.y_map.map(value(r.y));
            if !x.is_finite() || !y.is_finite() || x.abs() == f64::MAX || y.abs() == f64::MAX {
                if !r.skip_invalid {
                    self.last = None;
                }
                continue;
            }
            let previous = self.last.replace([x, y]);
            let Some([last_x, last_y]) = previous else {
                return Some(Ok(PathCommand::Move([x, y])));
            };
            let endpoint = PathCommand::Line([x, y]);
            let middle = match r.interpolation {
                Interpolation::Linear => return Some(Ok(endpoint)),
                Interpolation::StepStart => [x, last_y],
                Interpolation::StepEnd => [last_x, y],
                Interpolation::StepCenterX => [(last_x + x) / 2., last_y],
                Interpolation::StepCenterY => [last_x, (last_y + y) / 2.],
            };
            self.pending = match r.interpolation {
                Interpolation::StepCenterX => [
                    Some(PathCommand::Line([(last_x + x) / 2., y])),
                    Some(endpoint),
                ],
                Interpolation::StepCenterY => [
                    Some(PathCommand::Line([x, (last_y + y) / 2.])),
                    Some(endpoint),
                ],
                _ => [Some(endpoint), None],
            };
            return Some(Ok(PathCommand::Line(middle)));
        }
        None
    }
}
impl FusedIterator for SeriesPath<'_, '_> {}
