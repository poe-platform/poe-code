use super::*;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let result = (|| -> Result<BuiltinOutcome, String> {
        // Common option validation has already run in cmd_xan.
        let mut operands = Vec::new();
        let mut delimiter = None;
        let mut output = None;
        let mut no_headers = false;
        let mut positional = false;
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            if !positional && arg == "--" {
                positional = true;
            } else if positional || !arg.starts_with('-') || arg == "-" {
                operands.push(arg.clone());
            } else {
                let (name, attached) = if let Some(long) = arg.strip_prefix("--") {
                    long.split_once('=')
                        .map_or((long, None), |(name, value)| (name, Some(value)))
                } else {
                    (&arg[1..2], (arg.len() > 2).then(|| &arg[2..]))
                };
                match name {
                    "h" | "help" => {
                        return Ok(ok_out(
                            "Usage: xan map [options] EXPRESSIONS [INPUT]\nAppend computed columns with expression AS name clauses, separated by commas.\nAliases may be quoted; unnamed columns use the expression as their name.\nOptions: -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n",
                        ));
                    }
                    "n" | "no-headers" => no_headers = true,
                    "d" | "delimiter" | "o" | "output" => {
                        let value = attached
                            .or_else(|| args.next().map(String::as_str))
                            .ok_or("missing option value")?;
                        if matches!(name, "d" | "delimiter") {
                            delimiter = if value == "\\t" {
                                Some('\t')
                            } else {
                                value.chars().next()
                            };
                        } else {
                            output = Some(value);
                        }
                    }
                    _ => return Err("unsupported option".into()),
                }
            }
        }
        let source = operands.first().ok_or("expected expressions")?;
        let memory = budget.alloc_guard.scope();
        memory.reserve(source.len().saturating_mul(128))?;
        let projections = projections(source, budget)?;
        let text = read_csv_input(&operands[1..], stdin, cwd, fs, budget)?;
        memory.reserve(text.len().saturating_mul(128))?;
        let rows = parse_csv_rows(&text, detect_xan_delim(&text, delimiter));
        let headers = if no_headers {
            vec![String::new(); rows.first().map_or(0, Vec::len)]
        } else {
            rows.first().cloned().unwrap_or_default()
        };
        let delimiter = match output {
            Some(path) if path.ends_with(".tsv") => '\t',
            Some(path) if path.ends_with(".psv") => '|',
            Some(path) if path.ends_with(".ssv") => ';',
            _ => ',',
        };
        let mut out = String::new();
        for (index, row) in rows.iter().enumerate() {
            budget.tick_iteration()?;
            if row.len() != headers.len() {
                return Err("inconsistent field count".into());
            }
            let row_memory = budget.alloc_guard.scope();
            let row_bytes = row
                .iter()
                .fold(0usize, |size, cell| size.saturating_add(cell.len()));
            row_memory.reserve(
                row_bytes
                    .saturating_add(source.len())
                    .saturating_mul(projections.len().saturating_add(1))
                    .saturating_mul(128),
            )?;
            let mut mapped = row.clone();
            for &(expression, alias) in &projections {
                budget.tick_iteration()?;
                mapped.push(if index == 0 && !no_headers {
                    alias.to_owned()
                } else {
                    eval_xan_value_expr(expression, &headers, row)
                        .ok_or("invalid or unsupported expression")?
                });
            }
            let formatted = format_csv_row(&mapped, delimiter);
            if out.len().saturating_add(formatted.len()) > budget.remaining_output_bytes() {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                )));
            }
            memory.reserve(formatted.len().saturating_mul(2))?;
            out.push_str(&formatted);
        }
        if let Some(path) = output.filter(|path| *path != "-") {
            let full = resolve_posix_path(cwd, path);
            write_operand(fs, budget, &full, out.as_bytes(), FuseCreateFlag::Write)?;
            Ok(ok_out(""))
        } else {
            Ok(ok_out(&out))
        }
    })();
    result.unwrap_or_else(|error| err_out(&format!("xan map: {error}\n"), 1))
}

// Aliases and clause separators are only meaningful outside calls and literals.
fn projections<'a>(
    source: &'a str,
    budget: &ExecutionBudget,
) -> Result<Vec<(&'a str, &'a str)>, String> {
    let mut projections = Vec::new();
    let mut start = 0;
    let mut alias = None;
    let mut quote = None;
    let mut depth = 0usize;
    let mut units = 0usize;
    for (index, ch) in source
        .char_indices()
        .chain(std::iter::once((source.len(), ',')))
    {
        budget.tick_iteration()?;
        // Bound recursion in the shared evaluator, including flat operator chains.
        if matches!(ch, '(' | '+' | '-' | '*' | '/' | '%') {
            units += 1;
            if units > budget.limits.max_parse_units.min(128) {
                return Err("expression complexity limit exceeded".into());
            }
        }
        if let Some(delimiter) = quote {
            if ch == delimiter {
                quote = None;
            }
            continue;
        }
        match ch {
            '\'' | '"' => quote = Some(ch),
            '(' => {
                depth += 1;
                if depth > 32 {
                    return Err("expression nesting limit exceeded".into());
                }
            }
            ')' => depth = depth.checked_sub(1).ok_or("unbalanced expression")?,
            'a' | 'A' if depth == 0 => {
                let rest = &source[index..];
                if rest
                    .get(..2)
                    .is_some_and(|word| word.eq_ignore_ascii_case("as"))
                    && source[..index].ends_with(char::is_whitespace)
                    && rest[2..].starts_with(char::is_whitespace)
                {
                    if alias.replace((index, index + 2)).is_some() {
                        return Err("repeated expression alias".into());
                    }
                }
            }
            ',' if depth == 0 => {
                let (expression, name) = if let Some((end, begin)) = alias.take() {
                    let name = source[begin..index].trim();
                    let name = if name.starts_with(['\'', '"']) {
                        let delimiter = name.as_bytes()[0] as char;
                        name.strip_prefix(delimiter)
                            .and_then(|value| value.strip_suffix(delimiter))
                            .filter(|value| !value.contains(delimiter))
                            .ok_or("invalid expression alias")?
                    } else {
                        if !name.chars().enumerate().all(|(index, ch)| {
                            ch == '_'
                                || ch.is_ascii_alphabetic()
                                || index > 0 && ch.is_ascii_digit()
                        }) {
                            return Err("invalid expression alias".into());
                        }
                        name
                    };
                    (source[start..end].trim(), name)
                } else {
                    let expression = source[start..index].trim();
                    (expression, expression)
                };
                if expression.is_empty() || name.is_empty() {
                    return Err("expected expression and alias".into());
                }
                projections.push((expression, name));
                if projections.len() > budget.limits.max_parse_units {
                    return Err("expression count limit exceeded".into());
                }
                start = index + 1;
            }
            _ => {}
        }
    }
    if quote.is_some() || depth != 0 {
        return Err("unterminated expression".into());
    }
    Ok(projections)
}
