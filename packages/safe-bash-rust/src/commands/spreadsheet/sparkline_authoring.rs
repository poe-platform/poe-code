// SPDX-License-Identifier: MPL-2.0
//! Cell-chart construction follows LibreOffice's InsertSparklines behavior.
//! See sparkline-NOTICE.md for the upstream revision and regression sources.
use super::{Sparkline, SparklineGroup, Spreadsheet, sheet_name::quote_sheet};
use crate::commands::structured::xlsx_idx_to_col_ref;

impl Spreadsheet {
    /// Construct a group without changing cells or recalculating the workbook.
    /// A horizontal destination splits source columns; a vertical destination
    /// splits rows. One destination retains the original one-dimensional source.
    /// `target` is an inclusive [top, left, bottom, right] rectangle.
    pub fn create_sparklines(
        &self,
        sheet: usize,
        source: &str,
        target: [usize; 4],
        mut group: SparklineGroup,
        limit: usize,
    ) -> Result<SparklineGroup, String> {
        let [top, left, bottom, right] = target;
        if sheet >= self.sheets.len()
            || top > bottom
            || left > right
            || bottom >= 1_048_576
            || right >= 16_384
            || top != bottom && left != right
        {
            return Err("Choose one row or column of sparkline destinations".into());
        }
        let count = (bottom - top + 1).max(right - left + 1);
        let mut work = limit
            .checked_sub(count.saturating_mul(512))
            .ok_or("Sparkline creation exceeds its limit")?;
        for text in group
            .attributes
            .iter()
            .map(|(key, value)| key.len() + value.len())
            .chain(
                group
                    .colors
                    .iter()
                    .map(|(key, value)| key.len() + value.as_ref().map_or(0, String::len)),
            )
            .chain([
                source.len(),
                group.uid.as_ref().map_or(0, String::len),
                group.formula.as_ref().map_or(0, String::len),
            ])
        {
            work = work
                .checked_sub(text.saturating_mul(8))
                .ok_or("Sparkline creation exceeds its limit")?;
        }
        let source = source.trim();
        let source = source.strip_prefix('=').unwrap_or(source).trim();
        if let Some(formula) = &mut group.formula {
            let trimmed = formula.trim();
            *formula = trimmed
                .strip_prefix('=')
                .unwrap_or(trimmed)
                .trim()
                .to_owned();
        }
        let origin = (sheet, top, left);
        let dated = group
            .attributes
            .get("dateAxis")
            .is_some_and(|v| matches!(v.as_str(), "1" | "true"));
        let mut requests = vec![(source, origin)];
        if dated {
            requests.push((
                group.formula.as_deref().ok_or("Choose a date-axis range")?,
                origin,
            ));
        }
        let resolution = work / 2;
        work -= resolution;
        let ranges = self.resolve_ranges(&requests, resolution)?;
        let (input_sheet, [r, c, b, d]) = ranges[0];
        let horizontal = left != right;
        let length = if count == 1 {
            if r != b && c != d {
                return Err("One sparkline needs one row or column of data".into());
            }
            (b - r + 1).max(d - c + 1)
        } else if horizontal && d - c + 1 == count {
            b - r + 1
        } else if !horizontal && b - r + 1 == count {
            d - c + 1
        } else {
            return Err(
                "The data and destination ranges must have matching rows or columns".into(),
            );
        };
        if dated {
            let (_, [r, c, b, d]) = ranges[1];
            if r != b && c != d || (b - r + 1).max(d - c + 1) != length {
                return Err("The date axis must have one date per data point".into());
            }
        }
        if let Some(formula) = &group.formula {
            group.formula = Some(self.qualify_formula(formula, origin, &mut work)?);
        }
        group.sparklines = Vec::with_capacity(count);
        if count == 1 {
            group.sparklines.push(Sparkline {
                row: top,
                column: left,
                formula: self.qualify_formula(source, origin, &mut work)?,
            });
        } else {
            let prefix = quote_sheet(&self.sheets[input_sheet].name);
            for offset in 0..count {
                let [r, c, b, d] = if horizontal {
                    [r, c + offset, b, c + offset]
                } else {
                    [r + offset, c, r + offset, d]
                };
                let formula = format!(
                    "{prefix}!{}{}:{}{}",
                    xlsx_idx_to_col_ref(c),
                    r + 1,
                    xlsx_idx_to_col_ref(d),
                    b + 1
                );
                work = work
                    .checked_sub(formula.len() + 128)
                    .ok_or("Sparkline creation exceeds its limit")?;
                group.sparklines.push(Sparkline {
                    row: top + if horizontal { 0 } else { offset },
                    column: left + if horizontal { offset } else { 0 },
                    formula,
                });
            }
        }
        group.validate_options()?;
        Ok(group)
    }
}

impl SparklineGroup {
    /// Validate editable options while retaining unresolved imported sources.
    /// Source ranges are checked separately when created or changed.
    pub fn validate_options(&self) -> Result<(), String> {
        if !self.valid() {
            return Err("Invalid sparkline options".into());
        }
        let mut custom = [None; 2];
        for (index, (axis, bound)) in [("minAxisType", "manualMin"), ("maxAxisType", "manualMax")]
            .into_iter()
            .enumerate()
        {
            if self.attributes.get(axis).is_some_and(|v| v == "custom") {
                custom[index] = Some(
                    self.attributes
                        .get(bound)
                        .and_then(|v| v.parse::<f64>().ok())
                        .filter(|v| v.is_finite())
                        .ok_or("Enter a finite custom axis bound")?,
                );
            }
        }
        if let [Some(min), Some(max)] = custom
            && min > max
        {
            return Err("The maximum axis bound must be at least the minimum".into());
        }
        Ok(())
    }
}
