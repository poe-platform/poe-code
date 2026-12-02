//! Worksheet pagination in points. The repeated-title and fit-to-page rules
//! adapt Gnumeric src/print.c (92b06de44d98a31045660d2d84db408692aa1f81).
//! Copyright 2007 Andreas J. Guelzow; Copyright 2007–2026 Morten Welinder.
//! GPL-2.0-or-later; see LICENSE.GNUMERIC. Unlike Gnumeric's compute_group,
//! oversized cells continue on following pages instead of losing their tail.
use super::Axis;
use std::collections::{BTreeMap, BTreeSet};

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

    /// Largest uniform scale that fits the requested count without enlargement
    /// beyond `maximum`. A zero count means this axis does not constrain scale.
    pub fn fit(
        &self,
        available: f64,
        count: usize,
        maximum: f64,
        limit: usize,
    ) -> Result<f64, String> {
        if !available.is_finite() || available <= 0. || !maximum.is_finite() || maximum <= 0. {
            return Err("Invalid print scale geometry".into());
        }
        let mut work = limit;
        let measured = self.measure(&mut work)?;
        if count == 0 || measured.paginate(available / maximum, count, None, &mut work)? <= count {
            return Ok(maximum);
        }
        // This bound can fit the complete body plus any titles preceding it.
        let start = self
            .repeat
            .map_or(self.extent[0], |r| r[0].min(self.extent[0]));
        let size = measured.position(self.extent[1] + 1) - measured.position(start);
        let mut lower = (available / (size + 1.)).min(maximum);
        if measured.paginate(available / lower, count, None, &mut work)? > count {
            return Err("Manual page breaks exceed the requested page count".into());
        }
        let mut upper = maximum;
        for _ in 0..48 {
            charge(&mut work, 32)?;
            let scale = (lower + upper) / 2.;
            if measured.paginate(available / scale, count, None, &mut work)? > count {
                upper = scale;
            } else {
                lower = scale;
            }
        }
        Ok(lower)
    }
}
impl Measured<'_> {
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
        if !available.is_finite() || available <= 0. {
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
