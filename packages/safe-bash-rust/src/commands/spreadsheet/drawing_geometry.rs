//! Sparse worksheet coordinates shared by chart rendering and placement.
use super::{DrawingAnchor, DrawingMarker, pay};
use crate::commands::spreadsheet::{Axis, Spreadsheet};
use std::collections::{BTreeMap, BTreeSet};

fn emu(value: f64, scale: f64) -> Result<i128, String> {
    let value = (value * scale).round();
    if !value.is_finite() || value < 0. || value >= i64::MAX as f64 {
        return Err("Chart position exceeds coordinate limits".into());
    }
    Ok(value as i128)
}
struct Positions {
    default: i128,
    // Cumulative deviation from the default size, after each changed axis.
    changes: Vec<(usize, i128)>,
    maximum: usize,
}
impl Positions {
    fn new(
        axes: &BTreeMap<usize, Axis>,
        filtered: &BTreeSet<usize>,
        default: f64,
        maximum: usize,
        pixel_rows: bool,
        work: &mut usize,
    ) -> Result<Self, String> {
        pay(work, 128)?;
        let size_emu = |points| emu(if pixel_rows { super::anchors::row_points(points) } else { points }, 12700.);
        let default_size = size_emu(default)?;
        let mut changes = Vec::new();
        let mut entries = axes.iter().peekable();
        let mut hidden = filtered.iter().peekable();
        let mut delta = 0;
        loop {
            let index = match (entries.peek(), hidden.peek()) {
                (Some((a, _)), Some(b)) => **a.min(b),
                (Some((a, _)), None) => **a,
                (None, Some(b)) => **b,
                (None, None) => break,
            };
            pay(work, 64)?;
            if index >= maximum {
                return Err("Invalid chart row or column index".into());
            }
            let axis = if entries.peek().is_some_and(|(key, _)| **key == index) {
                entries.next().map(|(_, axis)| axis)
            } else {
                None
            };
            let filtered = hidden.peek().is_some_and(|key| **key == index);
            if filtered {
                hidden.next();
            }
            let size = if filtered || axis.is_some_and(|axis| axis.hidden) {
                0
            } else {
                size_emu(axis.and_then(|axis| axis.size).unwrap_or(default))?
            };
            if size != default_size {
                delta += size - default_size;
                changes.push((index, delta));
            }
        }
        Ok(Self {
            default: default_size,
            changes,
            maximum,
        })
    }
    fn position(&self, index: usize, offset: i64) -> Result<i128, String> {
        if index >= self.maximum {
            return Err("Invalid chart anchor coordinate".into());
        }
        let end = self.changes.partition_point(|(at, _)| *at < index);
        Ok(index as i128 * self.default
            + i128::from(offset)
            + end.checked_sub(1).map_or(0, |last| self.changes[last].1))
    }
    fn locate(&self, position: i128) -> Result<(usize, i64), String> {
        let (mut low, mut high) = (0, self.maximum);
        while high - low > 1 {
            let middle = low + (high - low) / 2;
            if self.position(middle, 0)? <= position {
                low = middle;
            } else {
                high = middle;
            }
        }
        let offset = position - self.position(low, 0)?;
        Ok((
            low,
            i64::try_from(offset).map_err(|_| "Chart position exceeds coordinate limits")?,
        ))
    }
    fn boundary(&self, index: usize) -> Result<i128, String> {
        if index == self.maximum {
            Ok(index as i128 * self.default + self.changes.last().map_or(0, |v| v.1))
        } else {
            self.position(index, 0)
        }
    }
    fn covered(&self, start: i128, end: i128) -> Result<Option<[usize; 2]>, String> {
        let start = start.max(0);
        let end = end.min(self.boundary(self.maximum)?);
        if end <= start {
            return Ok(None);
        }
        // End positions are exclusive. One EMU avoids adding a blank cell
        // when a drawing or merged region ends exactly at a boundary.
        Ok(Some([self.locate(start)?.0, self.locate(end - 1)?.0]))
    }
}
/// Sparse visible worksheet coordinates, reusable across chart panes and placement.
pub struct DrawingCoordinates {
    columns: Positions,
    rows: Positions,
}
impl DrawingCoordinates {
    /// Trim hidden/filtered edge cells from an inclusive worksheet rectangle.
    /// Interior hidden positions retain their original worksheet identities.
    pub fn visible_cells(
        &self,
        [top, left, bottom, right]: [usize; 4],
    ) -> Result<Option<[usize; 4]>, String> {
        if top > bottom
            || left > right
            || bottom >= self.rows.maximum
            || right >= self.columns.maximum
        {
            return Err("Invalid worksheet range".into());
        }
        let rows = self
            .rows
            .covered(self.rows.boundary(top)?, self.rows.boundary(bottom + 1)?)?;
        let columns = self.columns.covered(
            self.columns.boundary(left)?,
            self.columns.boundary(right + 1)?,
        )?;
        Ok(rows
            .zip(columns)
            .map(|([top, bottom], [left, right])| [top, left, bottom, right]))
    }

    pub(in crate::commands::spreadsheet) fn covered_cells(
        &self,
        anchor: &DrawingAnchor,
    ) -> Result<Option<[usize; 4]>, String> {
        let [x, y, width, height] = self.bounds(anchor)?;
        // Negative absolute positions are valid DrawingML. Clip to the sheet.
        let rows = self
            .rows
            .covered(emu(y.max(0.), 9525.)?, emu((y + height).max(0.), 9525.)?)?;
        let columns = self
            .columns
            .covered(emu(x.max(0.), 9525.)?, emu((x + width).max(0.), 9525.)?)?;
        Ok(rows
            .zip(columns)
            .map(|([top, bottom], [left, right])| [top, left, bottom, right]))
    }

    /// Axis sizes and defaults are points; returned bounds and placements use CSS pixels.
    /// Effective display sizes may differ from stored sizes without editing the workbook.
    pub fn new(
        columns: &BTreeMap<usize, Axis>,
        rows: &BTreeMap<usize, Axis>,
        defaults: [f64; 2],
        filtered: &BTreeSet<usize>,
        work: &mut usize,
    ) -> Result<Self, String> {
        Ok(Self {
            columns: Positions::new(columns, &BTreeSet::new(), defaults[0], 16_384, false, work)?,
            rows: Positions::new(rows, filtered, defaults[1], 1_048_576, false, work)?,
        })
    }
    fn point(&self, marker: DrawingMarker) -> Result<[i128; 2], String> {
        Ok([
            self.columns.position(marker.column, marker.column_offset)?,
            self.rows.position(marker.row, marker.row_offset)?,
        ])
    }
    pub fn bounds(&self, anchor: &DrawingAnchor) -> Result<[f64; 4], String> {
        let values = match *anchor {
            DrawingAnchor::TwoCell { from, to } => {
                let [x, y] = self.point(from)?;
                let [right, bottom] = self.point(to)?;
                [x, y, (right - x).max(0), (bottom - y).max(0)]
            }
            DrawingAnchor::OneCell {
                from,
                width,
                height,
            } => {
                let [x, y] = self.point(from)?;
                [x, y, i128::from(width), i128::from(height)]
            }
            DrawingAnchor::Absolute {
                x,
                y,
                width,
                height,
            } => [x, y, width, height].map(i128::from),
        };
        Ok(values.map(|value| value as f64 / 9525.))
    }
    fn marker_at(
        &self,
        original: DrawingMarker,
        [x, y]: [i128; 2],
    ) -> Result<DrawingMarker, String> {
        let before = self.point(original)?;
        let (column, column_offset) = if x == before[0] {
            (original.column, original.column_offset)
        } else {
            self.columns.locate(x)?
        };
        let (row, row_offset) = if y == before[1] {
            (original.row, original.row_offset)
        } else {
            self.rows.locate(y)?
        };
        Ok(DrawingMarker {
            row,
            column,
            row_offset,
            column_offset,
        })
    }
}
impl DrawingCoordinates {
    /// Place an anchor in this display layout while retaining its placement mode.
    pub fn anchor_at(
        &self,
        original: &DrawingAnchor,
        bounds: [f64; 4],
    ) -> Result<DrawingAnchor, String> {
        if bounds.iter().any(|v| !v.is_finite() || *v < 0.) {
            return Err("Drawing position and size must be finite and nonnegative".into());
        }
        let [x, y, width, height] = bounds.map(|v| emu(v, 9525.));
        let (x, y, width, height) = (x?, y?, width?, height?);
        if self.bounds(original)? == bounds {
            return Ok(original.clone());
        }
        Ok(match *original {
            DrawingAnchor::TwoCell { from, to } => DrawingAnchor::TwoCell {
                from: self.marker_at(from, [x, y])?,
                to: self.marker_at(to, [x + width, y + height])?,
            },
            DrawingAnchor::OneCell { from, .. } => DrawingAnchor::OneCell {
                from: self.marker_at(from, [x, y])?,
                width: width as i64,
                height: height as i64,
            },
            DrawingAnchor::Absolute { .. } => DrawingAnchor::Absolute {
                x: x as i64,
                y: y as i64,
                width: width as i64,
                height: height as i64,
            },
        })
    }
}

impl Spreadsheet {
    pub(super) fn drawing_coordinates(
        &self,
        sheet: usize,
        work: &mut usize,
    ) -> Result<DrawingCoordinates, String> {
        let source = self.sheets.get(sheet).ok_or("Unknown chart worksheet")?;
        let filter_budget = *work / 8;
        pay(work, filter_budget)?;
        let filtered = self.filtered_rows(sheet, filter_budget)?;
        Ok(DrawingCoordinates {
            columns: Positions::new(&source.columns, &BTreeSet::new(),
                source.default_column_width.unwrap_or(48.), 16_384, false, work)?,
            rows: Positions::new(&source.rows, &filtered,
                source.default_row_height.unwrap_or(12.75), 1_048_576, true, work)?,
        })
    }

    /// CSS-pixel rectangles using Excel's per-row whole-pixel grid.
    /// Stored point heights and fractional EMU offsets remain unchanged.
    /// Filtered and manually hidden axes collapse as in `render_charts`.
    pub fn chart_bounds(
        &self,
        sheet: usize,
        positions: &[DrawingAnchor],
        limit: usize,
    ) -> Result<Vec<[f64; 4]>, String> {
        let mut work = limit;
        let coordinates = self.drawing_coordinates(sheet, &mut work)?;
        positions
            .iter()
            .map(|anchor| {
                pay(&mut work, 128)?;
                coordinates.bounds(anchor)
            })
            .collect()
    }

    /// Place an existing anchor using stored worksheet sizes. Retains its mode
    /// and unchanged hidden-axis markers without changing the workbook.
    pub fn chart_anchor_at(
        &self,
        sheet: usize,
        original: &DrawingAnchor,
        bounds: [f64; 4],
        limit: usize,
    ) -> Result<DrawingAnchor, String> {
        // Charts need an area; the shared placement API also handles horizontal
        // and vertical connectors whose authored extents legitimately have zero axes.
        if bounds[2] <= 0.
            || bounds[3] <= 0.
            || emu(bounds[2], 9525.)? == 0
            || emu(bounds[3], 9525.)? == 0
        {
            return Err("Chart size is too small".into());
        }
        let mut work = limit;
        let coordinates = self.drawing_coordinates(sheet, &mut work)?;
        coordinates.anchor_at(original, bounds)
    }
}
