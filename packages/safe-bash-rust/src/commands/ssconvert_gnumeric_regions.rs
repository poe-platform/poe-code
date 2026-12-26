use super::{WorkbookSheet, xlsx};
use crate::budget::ExecutionBudget;
use std::{collections::BTreeMap, sync::Arc};

// Gnumeric partitions defaults into rectangles. Resolve their last-region-wins
// styles at rectangle boundaries, then use XLSX axis defaults and explicit
// exceptions. Default rectangles never require allocating their cell area.
pub(in super::super) fn expand(
    sheet: &mut WorkbookSheet,
    size: (usize, usize),
    budget: &ExecutionBudget,
) -> Result<(), String> {
    let Some(typed) = sheet.typed.as_mut().filter(|s| !s.style_regions.is_empty()) else {
        return Ok(());
    };
    let error = "ssconvert: workbook style range exceeds byte limit\n";
    let mut remaining = budget.limits.max_input_bytes;
    let mut work = remaining;
    let mut rows = vec![0, size.0];
    let mut cols = vec![0, size.1];
    let mut styles = vec![Arc::new(xlsx::Style::default())];
    let mut ids = BTreeMap::new();
    let mut regions = Vec::new();
    for (range, style) in &typed.style_regions {
        budget.check_cancelled()?;
        remaining = remaining.checked_sub(128).ok_or(error)?;
        let id = *ids.entry(style.as_ref()).or_insert_with(|| {
            styles.push(style.clone());
            styles.len() - 1
        });
        let [r, c, end_r, end_c] = *range;
        let end_r = end_r.saturating_add(1).min(size.0);
        let end_c = end_c.saturating_add(1).min(size.1);
        if r < end_r && c < end_c {
            rows.extend([r, end_r]);
            cols.extend([c, end_c]);
            regions.push(([r, c, end_r, end_c], id));
        }
    }
    rows.sort_unstable();
    rows.dedup();
    cols.sort_unstable();
    cols.dedup();
    let width = cols.len() - 1;
    let height = rows.len() - 1;
    remaining = remaining
        .checked_sub(height.saturating_mul(width).saturating_mul(8))
        .ok_or(error)?;
    let mut grid = vec![0; height * width];
    for (y, row) in rows.windows(2).enumerate() {
        budget.check_cancelled()?;
        for (x, col) in cols.windows(2).enumerate() {
            for (range, id) in regions.iter().rev() {
                work = work.checked_sub(1).ok_or(error)?;
                if row[0] >= range[0]
                    && row[0] < range[2]
                    && col[0] >= range[1]
                    && col[0] < range[3]
                {
                    grid[y * width + x] = *id;
                    break;
                }
            }
        }
    }
    // Each column inherits its most prevalent style. Canonical defaults remain
    // sparse even when split around styled cells.
    let mut defaults = Vec::new();
    let mut column_counts = BTreeMap::<usize, usize>::new();
    for (x, col) in cols.windows(2).enumerate() {
        budget.check_cancelled()?;
        let mut counts = BTreeMap::<usize, usize>::new();
        for (y, row) in rows.windows(2).enumerate() {
            *counts.entry(grid[y * width + x]).or_default() += row[1] - row[0];
        }
        let id = *counts.iter().max_by_key(|(_, count)| *count).unwrap().0;
        defaults.push(id);
        *column_counts.entry(id).or_default() += col[1] - col[0];
    }
    let sheet_default = *column_counts
        .iter()
        .max_by_key(|(_, count)| *count)
        .unwrap()
        .0;
    for (x, col) in cols.windows(2).enumerate() {
        let id = defaults[x];
        if id == sheet_default {
            continue;
        }
        for c in col[0]..col[1] {
            remaining = remaining.checked_sub(128).ok_or(error)?;
            typed.columns.entry(c).or_default().style = Some(styles[id].clone());
        }
    }
    for (y, row) in rows.windows(2).enumerate() {
        budget.check_cancelled()?;
        let mut counts = BTreeMap::<usize, usize>::new();
        let mut exceptions = 0;
        for (x, col) in cols.windows(2).enumerate() {
            let id = grid[y * width + x];
            let count = col[1] - col[0];
            *counts.entry(id).or_default() += count;
            if id != defaults[x] {
                exceptions += count;
            }
        }
        let (&id, &count) = counts.iter().max_by_key(|(_, count)| *count).unwrap();
        // A row default overrides column defaults. Use it only when its record
        // plus exceptions costs less than the cells it replaces.
        let row_default = (size.1 - count + 1 < exceptions).then_some(id);
        if let Some(id) = row_default {
            for r in row[0]..row[1] {
                budget.check_cancelled()?;
                remaining = remaining.checked_sub(128).ok_or(error)?;
                typed.rows.entry(r).or_default().style = Some(styles[id].clone());
            }
        }
        for (x, col) in cols.windows(2).enumerate() {
            let id = grid[y * width + x];
            if id == row_default.unwrap_or(defaults[x]) {
                continue;
            }
            let count = (row[1] - row[0]).saturating_mul(col[1] - col[0]);
            let mut existing = 0;
            for (&(_, c), _) in typed.cells.range((row[0], 0)..(row[1], 0)) {
                work = work.checked_sub(1).ok_or(error)?;
                existing += usize::from(c >= col[0] && c < col[1]);
            }
            remaining = remaining
                .checked_sub((count - existing).saturating_mul(128))
                .ok_or(error)?;
            for r in row[0]..row[1] {
                budget.check_cancelled()?;
                for c in col[0]..col[1] {
                    work = work.checked_sub(1).ok_or(error)?;
                    typed
                        .cells
                        .entry((r, c))
                        .or_insert_with(|| xlsx::TypedCell {
                            value: None,
                            formula: None,
                            openformula: None,
                            formula_display: None,
                            format: Some(styles[id].number_format().to_owned()),
                            value_format: None,
                            style: Some(styles[id].clone()),
                            rich_text: None,
                        });
                }
            }
        }
    }
    // Unstyled existing cells still mean General, even if surrounding blanks
    // now inherit a promoted default. Keep every explicit cell override.
    if sheet_default != 0 {
        for cell in typed.cells.values_mut() {
            if cell.style.is_none() {
                cell.style = Some(styles[0].clone());
            }
        }
    }
    // Retain region bounds for the worksheet dimension; the final full-sheet
    // region supplies the promoted default to the existing XLSX writer.
    if sheet_default != 0 {
        typed.style_regions.push((
            [0, 0, size.0 - 1, size.1 - 1],
            styles[sheet_default].clone(),
        ));
    }
    Ok(())
}
