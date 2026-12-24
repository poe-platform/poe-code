use crate::ExecutionBudget;

pub(super) fn render(
    source: &str,
    rewritten: &str,
    context: usize,
    budget: &ExecutionBudget,
    mut output: impl FnMut(&str) -> Result<(), String>,
) -> Result<(), String> {
    budget.check_cancelled()?;
    if source == rewritten {
        return Ok(());
    }
    let memory = budget.alloc_guard.scope();
    let line_count = source.split_inclusive('\n').count() + rewritten.split_inclusive('\n').count();
    // Line slices, the new-to-old mapping, and at most one operation per line.
    memory.reserve(line_count.saturating_mul(64))?;
    let old: Vec<_> = source.split_inclusive('\n').collect();
    let new: Vec<_> = rewritten.split_inclusive('\n').collect();
    let mut mapped = vec![None; new.len()];
    let mut prefix = 0;
    while prefix < old.len().min(new.len()) && old[prefix] == new[prefix] {
        budget.tick_loop()?;
        mapped[prefix] = Some(prefix);
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < old.len().min(new.len()) - prefix
        && old[old.len() - suffix - 1] == new[new.len() - suffix - 1]
    {
        budget.tick_loop()?;
        mapped[new.len() - suffix - 1] = Some(old.len() - suffix - 1);
        suffix += 1;
    }
    let n = old.len() - prefix - suffix;
    let m = new.len() - prefix - suffix;
    if n > 0 && m > 0 {
        // Myers' shortest edit path stores only reachable diagonals. Sparse
        // rewrites do not allocate a matrix proportional to both file lengths.
        let mut trace: Vec<Vec<isize>> = Vec::new();
        let mut distance = 0;
        'search: for d in 0..=n + m {
            memory.reserve(
                (d + 1).saturating_mul(size_of::<isize>()) + 2 * size_of::<Vec<isize>>(),
            )?;
            let mut next = Vec::with_capacity(d + 1);
            for i in 0..=d {
                budget.tick_loop()?;
                let k = 2 * i as isize - d as isize;
                let mut x = if d == 0 {
                    0
                } else {
                    let prev = &trace[d - 1];
                    if i == 0 || (i < d && prev[i - 1] < prev[i]) {
                        prev[i]
                    } else {
                        prev[i - 1] + 1
                    }
                };
                let mut y = x - k;
                while x >= 0
                    && y >= 0
                    && (x as usize) < n
                    && (y as usize) < m
                    && old[prefix + x as usize] == new[prefix + y as usize]
                {
                    budget.tick_loop()?;
                    x += 1;
                    y += 1;
                }
                next.push(x);
                if x >= n as isize && y >= m as isize {
                    trace.push(next);
                    distance = d;
                    break 'search;
                }
            }
            trace.push(next);
        }
        let (mut x, mut y) = (n as isize, m as isize);
        for d in (1..=distance).rev() {
            budget.check_cancelled()?;
            let k = x - y;
            let i = ((k + d as isize) / 2) as usize;
            let prev = &trace[d - 1];
            let down = i == 0 || (i < d && prev[i - 1] < prev[i]);
            let px = if down { prev[i] } else { prev[i - 1] };
            let py = px - if down { k + 1 } else { k - 1 };
            while x > px && y > py {
                budget.check_cancelled()?;
                x -= 1;
                y -= 1;
                mapped[prefix + y as usize] = Some(prefix + x as usize);
            }
            x = px;
            y = py;
        }
    }

    // Each operation carries the zero-based line positions before that row.
    // Emit removed rows before added rows in each changed block.
    let mut ops = Vec::with_capacity(old.len() + new.len());
    let (mut x, mut y) = (0, 0);
    for (new_index, old_index) in mapped.into_iter().enumerate() {
        budget.check_cancelled()?;
        let Some(old_index) = old_index else { continue };
        while x < old_index {
            ops.push(('-', x, y));
            x += 1;
        }
        while y < new_index {
            ops.push(('+', x, y));
            y += 1;
        }
        ops.push((' ', x, y));
        x += 1;
        y += 1;
    }
    while x < old.len() {
        ops.push(('-', x, y));
        x += 1;
    }
    while y < new.len() {
        ops.push(('+', x, y));
        y += 1;
    }
    let mut cursor = 0;
    while cursor < ops.len() {
        budget.check_cancelled()?;
        if ops[cursor].0 == ' ' {
            cursor += 1;
            continue;
        }
        let start = cursor.saturating_sub(context);
        let mut end = (cursor + 1).saturating_add(context).min(ops.len());
        cursor += 1;
        while cursor < ops.len() && cursor <= end.saturating_add(context) {
            if ops[cursor].0 != ' ' {
                end = (cursor + 1).saturating_add(context).min(ops.len());
            }
            cursor += 1;
        }
        // The first row beyond the context may begin the next hunk.
        cursor = end;
        let (_, old_start, new_start) = ops[start];
        let (kind, x, y) = ops[end - 1];
        let old_end = x + usize::from(kind != '+');
        let new_end = y + usize::from(kind != '-');
        let width = old_end.max(new_end).to_string().len();
        output(&format!(
            "@@ -{old_start},{} +{new_start},{} @@\n",
            old_end - old_start,
            new_end - new_start,
        ))?;
        for &(kind, x, y) in &ops[start..end] {
            budget.check_cancelled()?;
            let left = if kind == '+' {
                String::new()
            } else {
                (x + 1).to_string()
            };
            let right = if kind == '-' {
                String::new()
            } else {
                (y + 1).to_string()
            };
            let line = if kind == '+' { new[y] } else { old[x] };
            output(&format!("{left:<width$} {right:<width$}│{kind}"))?;
            output(line.strip_suffix('\n').unwrap_or(line))?;
            output("\n")?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ShellLimits;

    #[test]
    fn sparse_rewrites_in_long_files_keep_separate_hunks() {
        let middle = "// unchanged\n".repeat(10_000);
        let source = format!("f(a);\n{middle}f(b);\n");
        let rewritten = format!("g(a);\n{middle}g(b);\n");
        let budget = ExecutionBudget::default();
        let mut result = String::new();
        render(&source, &rewritten, 1, &budget, |part| {
            result.push_str(part);
            Ok(())
        })
        .unwrap();
        assert_eq!(
            result,
            "@@ -0,2 +0,2 @@\n1  │-f(a);\n  1│+g(a);\n2 2│ // unchanged\n\
             @@ -10000,2 +10000,2 @@\n10001 10001│ // unchanged\n10002      │-f(b);\n      10002│+g(b);\n"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }

    #[test]
    fn preview_obeys_cancellation_work_memory_and_output_limits() {
        let cancelled = ExecutionBudget::default();
        cancelled.cancel_token.cancel();
        let work = ExecutionBudget::new(
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            None,
        );
        let memory = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 1,
                ..Default::default()
            },
            None,
        );
        for (budget, error) in [
            (&cancelled, "cancelled"),
            (&work, "maxLoopIterations"),
            (&memory, "Memory budget"),
        ] {
            let result = render("f(a);\n", "g(a);\n", 3, budget, |_| {
                panic!("must fail before output")
            });
            assert!(result.unwrap_err().contains(error), "{error}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
        let budget = ExecutionBudget::default();
        assert_eq!(
            render("f(a);\n", "g(a);\n", 3, &budget, |_| Err(
                "output byte limit exceeded".into()
            )),
            Err("output byte limit exceeded".into())
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
