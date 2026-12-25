use crate::budget::ExecutionBudget;

pub(super) fn render(
    names: &[String],
    width: usize,
    tabsize: usize,
    unicode: bool,
    out: &mut String,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    if names.is_empty() {
        return Ok(());
    }
    let lengths: Vec<usize> = names
        .iter()
        .map(|name| {
            if unicode {
                name.chars()
                    .map(|ch| super::super::coreutils::fold_char_width(ch as u32))
                    .sum()
            } else {
                crate::vfs::stream_string_to_bytes(name).len()
            }
        })
        .collect();
    // Never allocate or pad to the requested width: only filename column maxima.
    let mut columns = if width == 0 {
        names.len()
    } else {
        names.len().min(width.saturating_add(2) / 3).max(1)
    };
    let mut widths = vec![0; columns];
    let mut rows;
    loop {
        budget.tick_loop()?;
        rows = names.len().div_ceil(columns);
        columns = names.len().div_ceil(rows);
        widths.truncate(columns);
        widths.fill(0);
        let mut total = 0usize;
        for (column, column_width) in widths.iter_mut().enumerate() {
            budget.check_cancelled()?;
            let start = column * rows;
            let end = (start + rows).min(names.len());
            *column_width = lengths
                .get(start..end)
                .unwrap_or_default()
                .iter()
                .copied()
                .max()
                .unwrap_or(0);
            total = total.saturating_add(*column_width).saturating_add(2);
        }
        if width == 0 || columns == 1 || total.saturating_sub(2) <= width {
            break;
        }
        columns -= 1;
    }
    let append = |out: &mut String, value: &str| -> Result<(), String> {
        if value.len() > budget.remaining_output_bytes().saturating_sub(out.len()) {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        out.push_str(value);
        Ok(())
    };
    for row in 0..rows {
        let mut cells = 0;
        for (column, column_width) in widths.iter().enumerate() {
            budget.check_cancelled()?;
            let index = column * rows + row;
            let Some(name) = names.get(index) else { break };
            let target = cells + column_width + 2;
            append(out, name)?;
            cells += lengths[index];
            if index + rows < names.len() {
                while cells < target {
                    budget.check_cancelled()?;
                    let step = if tabsize == 0 {
                        0
                    } else {
                        tabsize - cells % tabsize
                    };
                    if step > 1 && step <= target - cells {
                        append(out, "\t")?;
                        cells += step;
                    } else {
                        append(out, " ")?;
                        cells += 1;
                    }
                }
            }
        }
        append(out, "\n")?;
    }
    Ok(())
}
