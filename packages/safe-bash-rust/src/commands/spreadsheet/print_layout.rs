//! Worksheet pagination in points. The repeated-title and fit-to-page rules
//! adapt Gnumeric src/print.c (92b06de44d98a31045660d2d84db408692aa1f81).
//! Copyright 2007 Andreas J. Guelzow; Copyright 2007–2026 Morten Welinder.
//! GPL-2.0-or-later; see LICENSE.GNUMERIC. Unlike Gnumeric's compute_group,
//! oversized cells continue on following pages instead of losing their tail.
use super::{
    Axis, DrawingCoordinates, Spreadsheet,
    model::{Print, Scale},
};
use std::collections::{BTreeMap, BTreeSet};

/// Apply Excel's print-error policy to a calculated cell's display text.
/// Text that resembles an error is unchanged. This borrows text and never
/// changes a value or formula. Gnumeric print-cell.c uses the same typed-error
/// distinction and renders dashes as em dash, hair space, em dash.
pub fn print_cell_text<'a>(
    value: Option<&super::Value<String>>,
    displayed: &'a str,
    errors: Option<&str>,
) -> Result<&'a str, String> {
    let replacement = match errors {
        None | Some("displayed") => displayed,
        Some("blank") => "",
        Some("dash") => "—\u{200a}—",
        Some("NA") => "#N/A",
        _ => return Err("Expected displayed, blank, dash or NA print errors".into()),
    };
    Ok(if matches!(value, Some(super::Value::Error(_))) {
        replacement
    } else {
        displayed
    })
}

/// One physical page's body on a worksheet axis. Indices are inclusive and
/// retain source identities, including hidden positions between visible cells.
#[derive(Clone, Debug, PartialEq)]
pub struct PrintBand {
    pub range: [usize; 2],
    /// Offset into the first cell when that cell exceeds a printable page.
    pub offset: f64,
    /// Visible body length, excluding repeated titles and the enclosing rule.
    pub size: f64,
    pub repeat: Option<[usize; 2]>,
    pub repeat_size: f64,
}

/// Use measured row sizes from the editor, or authored worksheet sizes. This
/// keeps page layout independent of the renderer's font-measurement backend.
pub struct PrintAxis<'a> {
    pub sizes: &'a BTreeMap<usize, Axis>,
    pub default_size: f64,
    pub hidden: &'a BTreeSet<usize>,
    pub extent: [usize; 2],
    pub repeat: Option<[usize; 2]>,
    /// A break precedes this zero-based source index.
    pub breaks: &'a BTreeSet<usize>,
}

struct Run {
    start: usize,
    end: usize,
    size: f64,
    position: f64,
}
struct Measured<'a> {
    axis: &'a PrintAxis<'a>,
    runs: Vec<Run>,
    total: f64,
}
fn charge(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work
        .checked_sub(amount)
        .ok_or("Print layout exceeds limit")?;
    Ok(())
}

impl Spreadsheet {
    /// Printable content bounds, without an explicit print area. Uses the same
    /// measured axes as rendering; never materializes a dense worksheet or
    /// recalculates formulas. Empty sheets return None.
    ///
    /// Content/fill/border/merge rules adapt Univer worksheet.ts
    /// getCellMatrixPrintRange, 4767b3b309467c283bbd52b725536ca73861e0fc.
    /// Copyright 2023-present DreamNum Co., Ltd.; Apache-2.0, LICENSE.Univer.
    /// Also includes live array/pivot output, tables and preserved drawings.
    /// Whole-axis formatting alone does not create printable cells.
    pub fn print_range(
        &self,
        sheet: usize,
        coordinates: &DrawingCoordinates,
        limit: usize,
    ) -> Result<Option<[usize; 4]>, String> {
        let source = self.sheets.get(sheet).ok_or("Unknown print worksheet")?;
        let mut work = limit;
        let mut result: Option<[usize; 4]> = None;
        let mut include = |area, work: &mut usize| -> Result<(), String> {
            charge(work, 64)?;
            if let Some([top, left, bottom, right]) = coordinates.visible_cells(area)? {
                result = Some(result.map_or([top, left, bottom, right], |a| {
                    [
                        a[0].min(top),
                        a[1].min(left),
                        a[2].max(bottom),
                        a[3].max(right),
                    ]
                }));
            }
            Ok(())
        };
        for (&(row, column), cell) in &source.cells {
            charge(&mut work, 64)?;
            let printable = cell.formula.is_some()
                || cell.rich_text.is_some()
                || cell.value.as_ref().is_some_and(|value| match value {
                    super::model::Value::Empty => false,
                    super::model::Value::Text(text) => !text.is_empty(),
                    _ => true,
                })
                || self.cell_style(sheet, row, column).is_some_and(|style| {
                    style
                        .attributes
                        .iter()
                        .any(|(key, value)| *key == "Back" && !value.is_empty())
                        && !style
                            .attributes
                            .iter()
                            .any(|(key, value)| *key == "Shade" && value == "0")
                        || style
                            .borders
                            .iter()
                            .any(|(_, kind, _)| (1..=13).contains(kind))
                });
            if printable {
                include([row, column, row, column], &mut work)?;
            }
        }
        let extent = |[row, column, width, height]: [usize; 4]| -> Result<[usize; 4], String> {
            let bottom = height.checked_sub(1).and_then(|h| row.checked_add(h));
            let right = width.checked_sub(1).and_then(|w| column.checked_add(w));
            Ok([
                row,
                column,
                bottom.ok_or("Invalid print range height")?,
                right.ok_or("Invalid print range width")?,
            ])
        };
        for &range in source.merges.iter() {
            include(extent(range)?, &mut work)?;
        }
        for array in &source.arrays {
            include(extent(array.range)?, &mut work)?;
        }
        for table in self
            .options
            .tables
            .iter()
            .filter(|table| table.sheet == sheet)
        {
            include(table.area, &mut work)?;
        }
        for ranges in [&self.spills.ranges, &self.spills.pivot_ranges] {
            for (&(_, row, column), &[width, height]) in
                ranges.range((sheet, 0, 0)..=(sheet, usize::MAX, usize::MAX))
            {
                include(extent([row, column, width, height])?, &mut work)?;
            }
        }
        let mut bounds = if let Some(drawing) = &source.drawing {
            drawing.print_bounds(self, sheet, coordinates, &mut work)?
        } else {
            Vec::new()
        };
        if let Some(drawing) = self.options.drawings.get(&sheet) {
            for anchor in drawing.visible_anchors(source, true, &mut work)? {
                bounds.push(coordinates.bounds(&anchor)?);
            }
        }
        if source.legacy_drawing.is_some() || source.controls.is_some() {
            let budget = work / 2;
            work -= budget;
            for control in self.form_checkboxes(sheet, budget)? {
                if control.visible && control.printable {
                    bounds.push(coordinates.bounds(&control.anchor)?);
                }
            }
        }
        for bounds in bounds {
            charge(&mut work, 64)?;
            if let Some(area) = coordinates.covered_cells(bounds)? {
                include(area, &mut work)?;
            }
        }
        Ok(result)
    }
}
impl PrintAxis<'_> {
    fn measure(&self, work: &mut usize) -> Result<Measured<'_>, String> {
        if self.extent[0] > self.extent[1]
            || self.extent[1] >= 1_048_576
            || !self.default_size.is_finite()
            || self.default_size < 0.
            || self
                .repeat
                .is_some_and(|[first, last]| first > last || last >= 1_048_576)
        {
            return Err("Invalid print axis geometry".into());
        }
        let end = self.extent[1].max(self.repeat.map_or(0, |r| r[1])) + 1;
        let mut indices = BTreeSet::new();
        for &index in self
            .sizes
            .range(..end)
            .map(|(i, _)| i)
            .chain(self.hidden.range(..end))
        {
            charge(work, 128)?;
            indices.insert(index);
        }
        let mut measured = Measured {
            axis: self,
            runs: Vec::new(),
            total: 0.,
        };
        let mut start = 0;
        for index in indices {
            measured.push(start, index, self.default_size, work)?;
            let axis = self.sizes.get(&index);
            let size = if self.hidden.contains(&index) || axis.is_some_and(|a| a.hidden) {
                0.
            } else {
                axis.and_then(|a| a.size).unwrap_or(self.default_size)
            };
            measured.push(index, index + 1, size, work)?;
            start = index + 1;
        }
        measured.push(start, end, self.default_size, work)?;
        Ok(measured)
    }

    /// Reserve one point for the enclosing grid rule, as in Gnumeric printing.
    pub fn pages(&self, available: f64, limit: usize) -> Result<Vec<PrintBand>, String> {
        let mut work = limit;
        let measured = self.measure(&mut work)?;
        let mut pages = Vec::new();
        measured.paginate(available, usize::MAX, Some(&mut pages), &mut work)?;
        Ok(pages)
    }

    /// Uniform scale that fits the requested count without enlargement beyond
    /// `maximum`. A single page reserves Gnumeric's two-point allowance; zero
    /// means this axis does not constrain scale.
    pub fn fit(
        &self,
        available: f64,
        count: usize,
        maximum: f64,
        limit: usize,
    ) -> Result<f64, String> {
        let mut work = limit;
        self.measure(&mut work)?
            .fit(available, count, maximum, 0., &mut work)
    }
}
impl Measured<'_> {
    fn fit(
        &self,
        available: f64,
        count: usize,
        maximum: f64,
        heading: f64,
        work: &mut usize,
    ) -> Result<f64, String> {
        if !available.is_finite()
            || available <= 0.
            || !maximum.is_finite()
            || maximum <= 0.
            || !heading.is_finite()
            || heading < 0.
        {
            return Err("Invalid print scale geometry".into());
        }
        if count == 0 {
            return Ok(maximum);
        }
        let [first, last] = self.axis.extent;
        let before = self
            .axis
            .repeat
            .filter(|r| r[0] < first)
            .map_or(0., |[a, b]| {
                self.position((b + 1).min(first)) - self.position(a)
            });
        let size = self.position(last + 1) - self.position(first) + before;
        // Gnumeric's single-page fit has an extra point of rounding allowance.
        // For larger targets, use a valid one-page lower bound for bisection.
        let mut lower = (available / (size + heading + 2.)).min(maximum);
        if count != 1 && self.paginate(available / maximum - heading, count, None, work)? <= count {
            return Ok(maximum);
        }
        if self.paginate(available / lower - heading, count, None, work)? > count {
            return Err("Manual page breaks exceed the requested page count".into());
        }
        if count == 1 {
            return Ok(lower);
        }
        let mut upper = maximum;
        for _ in 0..48 {
            charge(work, 32)?;
            let scale = (lower + upper) / 2.;
            if self.paginate(available / scale - heading, count, None, work)? > count {
                upper = scale;
            } else {
                lower = scale;
            }
        }
        Ok(lower)
    }

    fn push(
        &mut self,
        start: usize,
        end: usize,
        size: f64,
        work: &mut usize,
    ) -> Result<(), String> {
        if !size.is_finite() || size < 0. {
            return Err("Invalid print axis size".into());
        }
        if start == end {
            return Ok(());
        }
        charge(work, 64)?;
        if let Some(last) = self.runs.last_mut().filter(|r| r.size == size) {
            last.end = end;
        } else {
            self.runs.push(Run {
                start,
                end,
                size,
                position: self.total,
            });
        }
        self.total += (end - start) as f64 * size;
        if !self.total.is_finite() {
            return Err("Print axis is too large".into());
        }
        Ok(())
    }
    fn run(&self, index: usize) -> usize {
        self.runs.partition_point(|r| r.end <= index)
    }
    fn position(&self, index: usize) -> f64 {
        self.runs.get(self.run(index)).map_or(self.total, |r| {
            r.position + (index - r.start) as f64 * r.size
        })
    }
    fn visible(&self, index: usize) -> usize {
        self.runs[self.run(index)..]
            .iter()
            .find(|r| r.size > 0.)
            .map_or(self.axis.extent[1] + 1, |r| index.max(r.start))
    }
    fn paginate(
        &self,
        available: f64,
        stop_after: usize,
        mut output: Option<&mut Vec<PrintBand>>,
        work: &mut usize,
    ) -> Result<usize, String> {
        if !available.is_finite() {
            return Err("No printable space remains".into());
        }
        if available <= 1. {
            return if output.is_none() {
                Ok(stop_after.saturating_add(1))
            } else {
                Err("No printable space remains".into())
            };
        }
        let last = self
            .runs
            .iter()
            .rev()
            .find(|r| r.size > 0. && r.start <= self.axis.extent[1])
            .map_or(0, |r| r.end.min(self.axis.extent[1] + 1));
        let mut start = self.visible(self.axis.extent[0]);
        let mut offset = 0.;
        let mut count = 0;
        while start < last {
            charge(work, 192)?;
            let repeat = self
                .axis
                .repeat
                .and_then(|[first, end]| (first < start).then(|| [first, end.min(start - 1)]));
            let repeat_size = repeat.map_or(0., |[first, end]| {
                self.position(end + 1) - self.position(first)
            });
            let body_space = available - repeat_size - 1.;
            if body_space <= 0. {
                // A fit probe must shrink further. Actual pagination must
                // report impossible titles rather than dropping body cells.
                return if output.is_none() {
                    Ok(stop_after.saturating_add(1))
                } else {
                    Err("Repeated print titles leave no space for content".into())
                };
            }
            let end = self
                .axis
                .breaks
                .range(start + 1..last)
                .next()
                .copied()
                .unwrap_or(last);
            let mut index = start;
            let mut remaining_offset = offset;
            let mut size = 0.;
            let mut next_offset = 0.;
            while index < end {
                charge(work, 32)?;
                let run = &self.runs[self.run(index)];
                let run_end = run.end.min(end);
                if run.size == 0. {
                    index = run_end;
                    continue;
                }
                let rest = run.size - remaining_offset;
                let space = body_space - size;
                if rest > space + 1e-9 {
                    if size > 0. {
                        break;
                    }
                    // Continue an oversized cell on a following physical page.
                    size = space;
                    next_offset = remaining_offset + space;
                    if next_offset <= remaining_offset {
                        return Err("Print scale is too small".into());
                    }
                    break;
                }
                size += rest;
                index += 1;
                remaining_offset = 0.;
                let extra =
                    (((body_space - size + 1e-9) / run.size).floor() as usize).min(run_end - index);
                size += extra as f64 * run.size;
                index += extra;
            }
            let final_index = if next_offset > 0. { index } else { index - 1 };
            if let Some(pages) = output.as_deref_mut() {
                pages.push(PrintBand {
                    range: [start, final_index],
                    offset,
                    size,
                    repeat,
                    repeat_size,
                });
            }
            count += 1;
            if count > stop_after {
                return Ok(count);
            }
            start = self.visible(index);
            offset = next_offset;
        }
        Ok(count)
    }
}

/// Physical paper dimensions are in points before applying the worksheet's
/// orientation. Headings reserve [row-label width, column-label height] and
/// scale with the cells. Missing margins in `print` mean zero here; a caller
/// resolving printer defaults supplies them explicitly without editing the file.
pub struct PrintPageSettings<'a> {
    pub print: &'a Print,
    pub paper: [f64; 2],
    pub headings: [f64; 2],
    pub center: [bool; 2],
    pub across_then_down: bool,
}

/// Row/column bands are stored once, instead of cloning them for every page in
/// their Cartesian product. All page coordinates and sizes are in points.
pub struct PrintLayout {
    pub paper: [f64; 2],
    pub scale: f64,
    pub headings: [f64; 2],
    rows: Vec<PrintBand>,
    columns: Vec<PrintBand>,
    pub margins: [f64; 4],
    usable: [f64; 2],
    center: [bool; 2],
    across_then_down: bool,
    first_page_number: u32,
    count: usize,
}
#[derive(Debug)]
pub struct PrintPage<'a> {
    pub number: u32,
    pub rows: &'a PrintBand,
    pub columns: &'a PrintBand,
    /// Position of the heading/title/body block within the physical paper.
    pub origin: [f64; 2],
}
impl PrintLayout {
    pub fn new(
        rows: &PrintAxis<'_>,
        columns: &PrintAxis<'_>,
        settings: &PrintPageSettings<'_>,
        limit: usize,
    ) -> Result<Self, String> {
        let PrintPageSettings {
            print,
            paper,
            headings,
            center,
            across_then_down,
        } = settings;
        let mut paper = *paper;
        match print.orientation {
            Some("landscape") => paper.swap(0, 1),
            None | Some("portrait") => (),
            _ => return Err("Invalid print orientation".into()),
        }
        let margins = print.margins.unwrap_or([None; 4]).map(|v| v.unwrap_or(0.));
        if paper.iter().any(|v| !v.is_finite() || *v <= 0.)
            || margins
                .iter()
                .chain(headings)
                .any(|v| !v.is_finite() || *v < 0.)
        {
            return Err("Invalid print page geometry".into());
        }
        let usable = [
            paper[0] - margins[0] - margins[1],
            paper[1] - margins[2] - margins[3],
        ];
        if usable.iter().any(|v| *v <= 0.) {
            return Err("No printable space remains".into());
        }
        if columns.extent[1] >= 16_384 || columns.repeat.is_some_and(|r| r[1] >= 16_384) {
            return Err("Invalid print column geometry".into());
        }
        let mut work = limit;
        let measured_rows = rows.measure(&mut work)?;
        let measured_columns = columns.measure(&mut work)?;
        let scale = match print.scale {
            Some(Scale::Fit(width, height)) => {
                if [width, height]
                    .iter()
                    .any(|v| !v.is_finite() || *v < 0. || v.fract() != 0. || *v > u32::MAX as f64)
                {
                    return Err("Invalid print page count".into());
                }
                let maximum =
                    measured_rows.fit(usable[1], height as usize, 1., headings[1], &mut work)?;
                measured_columns.fit(usable[0], width as usize, maximum, headings[0], &mut work)?
            }
            Some(Scale::Percentage(percent)) => {
                if !percent.is_finite() {
                    return Err("Invalid print scale".into());
                }
                let scale = percent / 100.;
                if scale > 0. { scale } else { 1. }
            }
            None => 1.,
        };
        let mut rows = Vec::new();
        let mut columns = Vec::new();
        measured_rows.paginate(
            usable[1] / scale - headings[1],
            usize::MAX,
            Some(&mut rows),
            &mut work,
        )?;
        measured_columns.paginate(
            usable[0] / scale - headings[0],
            usize::MAX,
            Some(&mut columns),
            &mut work,
        )?;
        let count = rows
            .len()
            .checked_mul(columns.len())
            .ok_or("Print layout exceeds limit")?;
        // Admit the eventual rendered page count even though the iterator does
        // not allocate its Cartesian product.
        charge(
            &mut work,
            count.checked_mul(64).ok_or("Print layout exceeds limit")?,
        )?;
        let first_page_number = if print.use_first_page_number {
            print.first_page_number.unwrap_or(1)
        } else {
            1
        };
        if count > 0 && (count - 1) > u32::MAX.saturating_sub(first_page_number) as usize {
            return Err("Print page number exceeds limit".into());
        }
        Ok(Self {
            paper,
            scale,
            headings: *headings,
            rows,
            columns,
            margins,
            usable,
            center: *center,
            across_then_down: *across_then_down,
            first_page_number,
            count,
        })
    }
    pub fn pages(&self) -> impl ExactSizeIterator<Item = PrintPage<'_>> {
        (0..self.count).map(|index| {
            let row = if self.across_then_down {
                index / self.columns.len()
            } else {
                index % self.rows.len()
            };
            let column = if self.across_then_down {
                index % self.columns.len()
            } else {
                index / self.rows.len()
            };
            let rows = &self.rows[row];
            let columns = &self.columns[column];
            let occupied = [
                (columns.size + columns.repeat_size + self.headings[0]) * self.scale,
                (rows.size + rows.repeat_size + self.headings[1]) * self.scale,
            ];
            let origin = [
                self.margins[0]
                    + if self.center[0] {
                        (self.usable[0] - occupied[0]) / 2.
                    } else {
                        0.
                    },
                self.margins[2]
                    + if self.center[1] {
                        (self.usable[1] - occupied[1]) / 2.
                    } else {
                        0.
                    },
            ];
            PrintPage {
                number: self.first_page_number + index as u32,
                rows,
                columns,
                origin,
            }
        })
    }
}
