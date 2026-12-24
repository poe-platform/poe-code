use super::{BuiltinOutcome, err_out, eval_xan_value_expr, ok_out};
use crate::ExecutionBudget;

pub(super) fn run(args: &[String], budget: &ExecutionBudget) -> BuiltinOutcome {
    let result = evaluate(args, budget);
    match result {
        Ok(output) => ok_out(&output),
        Err(error) => err_out(&format!("xan eval: {error}\n"), 1),
    }
}

fn evaluate(args: &[String], budget: &ExecutionBudget) -> Result<String, String> {
    let mut headers = None;
    let mut row = None;
    let mut expression = None;
    let mut positional = false;
    let mut help = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        budget.tick_loop()?;
        if !positional && arg == "--" {
            positional = true;
        } else if !positional && matches!(arg.as_str(), "-h" | "--help") {
            help = true;
        } else if !positional && arg.starts_with('-') && arg != "-" {
            let (name, inline) = if let Some(long) = arg.strip_prefix("--") {
                long.split_once('=')
                    .map_or((long, None), |(k, v)| (k, Some(v)))
            } else if let Some(value) = arg.strip_prefix("-H") {
                ("headers", (!value.is_empty()).then_some(value))
            } else if let Some(value) = arg.strip_prefix("-R") {
                ("row", (!value.is_empty()).then_some(value))
            } else {
                return Err(format!("unsupported option {arg}"));
            };
            let slot = match name {
                "headers" => &mut headers,
                "row" => &mut row,
                _ => return Err(format!("unsupported option --{name}")),
            };
            let value = inline
                .or_else(|| args.next().map(String::as_str))
                .ok_or_else(|| format!("missing value for --{name}"))?;
            if slot.replace(value).is_some() {
                return Err(format!("repeated option --{name}"));
            }
        } else if expression.replace(arg.as_str()).is_some() {
            return Err("expected one expression and no input files".into());
        }
    }
    if help {
        return Ok("Usage: xan eval [options] <expr>\nEvaluate one bounded expression.\n  -H, --headers NAMES  Comma-separated column names\n  -R, --row VALUES     Comma-separated cell values\n  -h, --help           Display this message\nSupports arithmetic (+ - * / %), parentheses, literals, columns,\nand upper, lower, trim, len. Other expressions and --explain are unsupported.\n".into());
    }
    let expression = expression
        .filter(|s| !s.trim().is_empty())
        .ok_or("expected one expression")?;
    let input_bytes = expression
        .len()
        .saturating_add(headers.map_or(0, str::len))
        .saturating_add(row.map_or(0, str::len));
    if input_bytes > budget.limits.max_input_bytes {
        return Err("input byte limit exceeded".into());
    }
    // The shared CSV evaluator recurses over operators and nested calls. Bound
    // those before entering it, including unary chains and flat binary chains.
    // Count punctuation inside literals too: unsupported expressions can reach
    // the arithmetic fallback, whose operator scan does not tokenize strings.
    let mut units = 0usize;
    let mut depth = 0usize;
    let mut quote = None;
    for ch in expression.chars() {
        budget.tick_loop()?;
        if matches!(ch, '(' | '+' | '-' | '*' | '/' | '%') {
            units += 1;
            if units > budget.limits.max_parse_units.min(128) {
                return Err("expression complexity limit exceeded".into());
            }
        }
        if let Some(delimiter) = quote {
            if ch == delimiter {
                quote = None;
            } else if ch == '\\' {
                return Err(
                    "escaped literals are unsupported in the bounded expression profile".into(),
                );
            }
            continue;
        }
        match ch {
            '\'' | '"' => quote = Some(ch),
            '(' => depth += 1,
            ')' => depth = depth.checked_sub(1).ok_or("invalid expression")?,
            _ => {}
        }
    }
    if quote.is_some() || depth != 0 {
        return Err("invalid expression".into());
    }
    // Account for CSV cell allocations and the evaluator's live substring and
    // Unicode case-conversion buffers across its bounded recursive calls.
    let memory = budget.alloc_guard.scope();
    memory.reserve(
        input_bytes
            .saturating_mul(128)
            .saturating_add(expression.len().saturating_mul(units + 1).saturating_mul(4)),
    )?;
    let headers: Vec<String> = headers
        .map(|v| v.split(',').map(str::to_owned).collect())
        .unwrap_or_else(|| {
            row.map(|v| v.split(',').map(|_| String::new()).collect())
                .unwrap_or_default()
        });
    let row: Vec<String> = row
        .map(|v| v.split(',').map(str::to_owned).collect())
        .unwrap_or_else(|| vec![String::new(); headers.len()]);
    let value = eval_xan_value_expr(expression, &headers, &row)
        .ok_or("invalid or unsupported expression")?;
    budget.check_cancelled()?;
    Ok(format!("{value}\n"))
}
