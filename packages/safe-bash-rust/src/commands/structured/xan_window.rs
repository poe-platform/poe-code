use super::*;
use std::borrow::Cow;

struct Window<'a> {
    name: &'a str,
    label: &'a str,
    column: usize,
    offset: usize,
    fallback: &'a str,
}

// Window calls are deliberately flat. Split both calls and arguments without
// mistaking commas inside calls or quoted literals for expression separators.
fn split<'a>(
    source: &'a str,
    calls: bool,
    budget: &ExecutionBudget,
) -> Result<Vec<&'a str>, String> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut quote = None;
    let mut depth = 0usize;
    for (index, ch) in source.char_indices() {
        budget.tick_iteration()?;
        if let Some(delimiter) = quote {
            if ch == delimiter {
                quote = None;
            }
            continue;
        }
        match ch {
            '\'' | '"' => quote = Some(ch),
            '(' if calls && depth == 0 => depth = 1,
            '(' => return Err("nested window expressions are unsupported".into()),
            ')' => depth = depth.checked_sub(1).ok_or("unbalanced window expression")?,
            ',' if depth == 0 => {
                parts.push(source[start..index].trim());
                start = index + 1;
            }
            _ => {}
        }
    }
    if quote.is_some() || depth != 0 {
        return Err("unterminated window expression".into());
    }
    parts.push(source[start..].trim());
    Ok(parts)
}

fn unquote(value: &str) -> Result<&str, &'static str> {
    if value.starts_with(['\'', '"']) {
        let quote = value.as_bytes()[0] as char;
        if value.len() < 2 || !value.ends_with(quote) || value[1..value.len() - 1].contains(quote) {
            return Err("invalid quoted window value");
        }
        Ok(&value[1..value.len() - 1])
    } else if value.contains(['\'', '"']) {
        Err("invalid quoted window value")
    } else {
        Ok(value)
    }
}

impl<'a> Window<'a> {
    fn parse(
        source: &'a str,
        headers: &[String],
        budget: &ExecutionBudget,
    ) -> Result<Self, String> {
        let open = source.find('(').ok_or("expected a window function call")?;
        let mut quote = None;
        let mut close = None;
        for (index, ch) in source[open + 1..].char_indices() {
            if let Some(delimiter) = quote {
                if ch == delimiter {
                    quote = None;
                }
            } else if matches!(ch, '\'' | '"') {
                quote = Some(ch);
            } else if ch == ')' {
                close = Some(open + 1 + index);
                break;
            }
        }
        let close = close.ok_or("expected a window function call")?;
        let name = source[..open].trim();
        if !matches!(
            name,
            "row_number" | "lag" | "lead" | "cumsum" | "cummin" | "cummax" | "rolling_sum"
        ) {
            return Err(format!("unsupported window function: {name}"));
        }
        let alias = source[close + 1..].trim();
        let label = if alias.is_empty() {
            &source[..=close]
        } else {
            let (keyword, value) = alias
                .split_once(char::is_whitespace)
                .ok_or("expected AS alias")?;
            if !keyword.eq_ignore_ascii_case("as") {
                return Err("expected AS alias".into());
            }
            let value = value.trim();
            if !value.starts_with(['\'', '"']) && value.contains(char::is_whitespace) {
                return Err("expected a quoted window alias".into());
            }
            let label = unquote(value)?;
            if label.is_empty() {
                return Err("empty window alias".into());
            }
            label
        };
        let arguments = split(&source[open + 1..close], false, budget)?;
        let arity = if arguments == [""] {
            0
        } else {
            arguments.len()
        };
        let valid = match name {
            "row_number" => arity == 0,
            "lag" | "lead" => (1..=3).contains(&arity),
            "rolling_sum" => arity == 2,
            _ => arity == 1,
        };
        if !valid {
            return Err(format!("invalid arguments for {name}"));
        }
        let column = if name == "row_number" {
            0
        } else {
            let column = unquote(arguments[usize::from(name == "rolling_sum")])?;
            resolve_xan_col_endpoint(column, headers).ok_or("unknown window column")?
        };
        let offset = match name {
            "rolling_sum" => arguments[0],
            "lag" | "lead" => arguments.get(1).copied().unwrap_or("1"),
            _ => "1",
        };
        if offset.is_empty() || !offset.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("invalid window offset".into());
        }
        let offset = offset
            .parse::<usize>()
            .map_err(|_| "invalid window offset")?;
        if name == "rolling_sum" && offset == 0 {
            return Err("invalid window offset".into());
        }
        Ok(Self {
            name,
            label,
            column,
            offset,
            fallback: unquote(arguments.get(2).copied().unwrap_or(""))?,
        })
    }

    fn evaluate<'r>(
        &'r self,
        rows: &'r [Vec<String>],
        group: &[usize],
        position: usize,
        state: &mut f64,
    ) -> Result<Cow<'r, str>, &'static str> {
        if self.name == "row_number" {
            return Ok(Cow::Owned((position + 1).to_string()));
        }
        if matches!(self.name, "lag" | "lead") {
            let at = if self.name == "lag" {
                position.checked_sub(self.offset)
            } else {
                position.checked_add(self.offset)
            };
            return Ok(Cow::Borrowed(
                at.and_then(|at| group.get(at))
                    .map_or(self.fallback, |row| &rows[*row][self.column]),
            ));
        }
        let number = |index: usize| -> Result<f64, &'static str> {
            let value = rows[group[index]][self.column]
                .trim()
                .parse::<f64>()
                .map_err(|_| "expected a finite numeric value")?;
            if value.is_finite() {
                Ok(value)
            } else {
                Err("expected a finite numeric value")
            }
        };
        let current = number(position)?;
        *state = match self.name {
            "cumsum" | "rolling_sum" => *state + current,
            _ if position == 0 => current,
            "cummin" => state.min(current),
            "cummax" => state.max(current),
            _ => unreachable!(),
        };
        if !state.is_finite() {
            return Err("non-finite window result");
        }
        if self.name == "rolling_sum" {
            if position >= self.offset {
                *state -= number(position - self.offset)?;
            }
            if !state.is_finite() {
                return Err("non-finite window result");
            }
            if position + 1 < self.offset {
                return Ok(Cow::Borrowed(""));
            }
        }
        Ok(Cow::Owned(state.to_string()))
    }
}

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let fail = |error: &str| err_out(&format!("xan window: {error}\n"), 1);
    let mut options = BTreeMap::new();
    let mut operands = Vec::new();
    let mut positional = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if !positional && arg == "--" {
            positional = true;
            continue;
        }
        if positional || !arg.starts_with('-') || arg == "-" {
            operands.push(arg.clone());
            continue;
        }
        let (name, attached) = if let Some(long) = arg.strip_prefix("--") {
            long.split_once('=')
                .map_or((long, None), |(name, value)| (name, Some(value)))
        } else {
            let name = match arg.as_bytes().get(1) {
                Some(b'h') => "help",
                Some(b'n') => "no-headers",
                Some(b'g') => "groupby",
                Some(b'S') => "sorted",
                Some(b'O') => "overwrite",
                Some(b'o') => "output",
                Some(b'd') => "delimiter",
                _ => return fail("unsupported option in bounded CSV profile"),
            };
            (name, (arg.len() > 2).then(|| &arg[2..]))
        };
        let value = match name {
            "help" | "no-headers" | "sorted" | "overwrite" if attached.is_none() => "",
            "groupby" | "output" | "delimiter" => {
                match attached.or_else(|| args.next().map(String::as_str)) {
                    Some(value) => value,
                    None => return fail(&format!("missing value for --{name}")),
                }
            }
            _ => return fail("unsupported option in bounded CSV profile"),
        };
        if options.insert(name, value).is_some() {
            return fail(&format!("repeated option --{name}"));
        }
    }
    if options.contains_key("help") {
        return ok_out(
            "Usage: xan window [options] EXPRESSIONS [INPUT]\n\
Append window columns: row_number(), lag(COLUMN[, OFFSET[, DEFAULT]]),\n\
lead(COLUMN[, OFFSET[, DEFAULT]]), cumsum/cummin/cummax(COLUMN), rolling_sum(SIZE, COLUMN).\n\
Use AS NAME for aliases; nested expressions are unsupported.\n\
Options: -g/--groupby COLUMNS, -S/--sorted (consecutive groups),\n\
         -O/--overwrite (replace columns matching aliases), -n/--no-headers,\n\
         -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n",
        );
    }
    if !(1..=2).contains(&operands.len()) || operands[0].is_empty() {
        return fail("expected EXPRESSIONS [INPUT]");
    }
    let delimiter = match options.get("delimiter").copied() {
        Some("\\t") => Some('\t'),
        Some(value)
            if value.len() == 1
                && value.is_ascii()
                && !matches!(value.as_bytes()[0], 0 | 10 | 13 | 34) =>
        {
            value.chars().next()
        }
        Some(_) => return fail("unsupported delimiter"),
        None => None,
    };
    let text = match read_csv_input(&operands[1..], stdin, cwd, fs, budget) {
        Ok(text) => text,
        Err(error) => return fail(error.trim_end()),
    };
    if text.len() > budget.limits.max_input_bytes {
        return fail(&budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let memory = budget.alloc_guard.scope();
    // Covers parsed cells, row vectors, group keys/indices and compiled expressions.
    if let Err(error) = memory.reserve(
        text.len()
            .saturating_add(operands[0].len())
            .saturating_mul(128),
    ) {
        return fail(&error);
    }
    let rows = parse_csv_rows(&text, detect_xan_delim(&text, delimiter));
    let no_headers = options.contains_key("no-headers");
    let headers = if no_headers {
        rows.first()
            .map(|row| vec![String::new(); row.len()])
            .unwrap_or_default()
    } else {
        rows.first().cloned().unwrap_or_default()
    };
    let expressions = match split(&operands[0], true, budget) {
        Ok(parts) => parts,
        Err(error) => return fail(&error),
    };
    // An empty CSV has no column schema, matching the existing xan families.
    if rows.is_empty() {
        if let Some(path) = options.get("output").filter(|path| **path != "-")
            && let Err(error) = write_operand(
                fs,
                budget,
                &resolve_posix_path(cwd, path),
                b"",
                FuseCreateFlag::Write,
            )
        {
            return fail(&error);
        }
        return ok_out("");
    }
    let specs = match expressions
        .into_iter()
        .map(|source| Window::parse(source, &headers, budget))
        .collect::<Result<Vec<_>, _>>()
    {
        Ok(specs) => specs,
        Err(error) => return fail(&error),
    };
    let mut grouping = Vec::new();
    if let Some(selection) = options.get("groupby") {
        let selection = selection.trim();
        if selection.is_empty() {
            return fail("empty grouping selection");
        }
        let mut selected = vec![false; headers.len()];
        for part in selection.strip_prefix('!').unwrap_or(selection).split(',') {
            if let Err(error) = budget.tick_iteration() {
                return fail(&error);
            }
            if let Some((start, end)) = part.split_once(':') {
                for endpoint in [start, end] {
                    if !endpoint.trim().is_empty()
                        && resolve_xan_col_endpoint(endpoint, &headers).is_none()
                    {
                        return fail("unknown grouping column");
                    }
                }
            }
            let indices = resolve_xan_select_indices(part, &headers);
            if indices.is_empty() {
                return fail("unknown grouping column");
            }
            for column in indices {
                if let Err(error) = budget.tick_iteration() {
                    return fail(&error);
                }
                if !selected[column] {
                    grouping.push(column);
                    selected[column] = true;
                }
            }
        }
        if selection.starts_with('!') {
            grouping = (0..headers.len())
                .filter(|column| !selected[*column])
                .collect();
        }
        if grouping.is_empty() {
            return fail("empty grouping selection");
        }
    }
    let data = &rows[usize::from(!no_headers)..];
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut keys = BTreeMap::<Vec<&str>, usize>::new();
    let mut previous = None;
    let mut positions = Vec::with_capacity(data.len());
    for (index, row) in data.iter().enumerate() {
        if let Err(error) = budget.tick_iteration() {
            return fail(&error);
        }
        if row.len() != headers.len() {
            return fail("inconsistent field count");
        }
        let key = grouping
            .iter()
            .map(|column| row[*column].as_str())
            .collect::<Vec<_>>();
        let existing = if options.contains_key("sorted") {
            previous
                .as_ref()
                .filter(|(last, _)| *last == key)
                .map(|(_, group)| *group)
        } else {
            keys.get(&key).copied()
        };
        let group = existing.unwrap_or_else(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        if options.contains_key("sorted") {
            previous = Some((key, group));
        } else if existing.is_none() {
            keys.insert(key, group);
        }
        positions.push((group, groups[group].len()));
        groups[group].push(index);
    }
    // Each group needs one accumulator per expression; charge this product before allocation.
    if let Err(error) = memory.reserve(groups.len().saturating_mul(specs.len()).saturating_mul(8)) {
        return fail(&error);
    }
    let mut states = vec![vec![0.0; specs.len()]; groups.len()];
    let mut names = headers.iter().map(String::as_str).collect::<Vec<_>>();
    let mut targets = Vec::new();
    for spec in &specs {
        let target = options
            .contains_key("overwrite")
            .then(|| headers.iter().position(|name| name == spec.label))
            .flatten();
        targets.push(target.unwrap_or_else(|| {
            names.push(spec.label);
            names.len() - 1
        }));
    }
    // Covers each temporary row's Cow cells and the largest finite f64 rendering.
    if let Err(error) = memory.reserve(names.len().saturating_mul(384)) {
        return fail(&error);
    }
    let delimiter = match options.get("output").copied() {
        Some(path) if path.ends_with(".tsv") => "\t",
        Some(path) if path.ends_with(".psv") => "|",
        Some(path) if path.ends_with(".ssv") => ";",
        _ => ",",
    };
    let mut output = String::new();
    let mut append = |part: &str| -> Result<(), String> {
        if output.len().saturating_add(part.len()) > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        memory.reserve(part.len().saturating_mul(2))?;
        output.push_str(part);
        Ok(())
    };
    for index in 0..rows.len() {
        let values = if index == 0 && !no_headers {
            names
                .iter()
                .map(|name| Cow::Borrowed(*name))
                .collect::<Vec<_>>()
        } else {
            let index = index - usize::from(!no_headers);
            let (group, position) = positions[index];
            let mut values = data[index]
                .iter()
                .map(|cell| Cow::Borrowed(cell.as_str()))
                .collect::<Vec<_>>();
            values.resize(names.len(), Cow::Borrowed(""));
            for (spec_index, spec) in specs.iter().enumerate() {
                if let Err(error) = budget.tick_iteration() {
                    return fail(&error);
                }
                values[targets[spec_index]] = match spec.evaluate(
                    data,
                    &groups[group],
                    position,
                    &mut states[group][spec_index],
                ) {
                    Ok(value) => value,
                    Err(error) => return fail(error),
                };
            }
            values
        };
        let written = (|| -> Result<(), String> {
            for (column, cell) in values.iter().enumerate() {
                budget.tick_iteration()?;
                if column > 0 {
                    append(delimiter)?;
                }
                if cell.contains(delimiter)
                    || cell.contains(['"', '\r', '\n'])
                    || (values.len() == 1 && cell.is_empty())
                {
                    append("\"")?;
                    for (index, part) in cell.split('"').enumerate() {
                        if index > 0 {
                            append("\"\"")?;
                        }
                        append(part)?;
                    }
                    append("\"")?;
                } else {
                    append(cell)?;
                }
            }
            append("\n")
        })();
        if let Err(error) = written {
            return fail(&error);
        }
    }
    if let Some(path) = options.get("output").filter(|path| **path != "-") {
        if let Err(error) = write_operand(
            fs,
            budget,
            &resolve_posix_path(cwd, path),
            output.as_bytes(),
            FuseCreateFlag::Write,
        ) {
            return fail(&error);
        }
        ok_out("")
    } else {
        ok_out(&output)
    }
}
