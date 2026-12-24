use super::*;

const HELP: &str = "Usage: xan transform [options] COLUMNS EXPRESSION [INPUT]\n\
Edit selected CSV columns. Use _ for the current cell or a column name.\n\
Expressions: upper/lower/trim/len, literals, columns, arithmetic (+ - * / %).\n\
Options: -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n";

// Compile once, before reading data rows, so bad expressions also fail on header-only input.
pub(super) enum Expression<'a> {
    Cell(usize),
    Current,
    Literal(&'a str),
    Number(f64),
    Call(&'a str, Box<Self>),
    Binary(char, Box<Self>, Box<Self>),
}

impl<'a> Expression<'a> {
    pub(super) fn parse(source: &'a str, headers: &[String], depth: usize) -> Result<Self, &'static str> {
        if depth > 32 {
            return Err("expression nesting limit exceeded");
        }
        let source = source.trim();
        if source.is_empty() {
            return Err("empty expression");
        }
        if source == "_" {
            return Ok(Self::Current);
        }
        if let Some(index) = headers.iter().position(|name| name == source) {
            return Ok(Self::Cell(index));
        }
        if let Ok(number) = source.parse::<f64>() {
            return if number.is_finite() {
                Ok(Self::Number(number))
            } else {
                Err("non-finite number")
            };
        }
        let mut quote = None;
        let mut nesting = 0usize;
        let mut add = None;
        let mut multiply = None;
        let mut previous = None;
        let mut outer_close = None;
        for (index, ch) in source.char_indices() {
            if let Some(delimiter) = quote {
                if ch == delimiter {
                    quote = None;
                }
                continue;
            }
            match ch {
                '\'' | '"' => quote = Some(ch),
                '(' => nesting += 1,
                ')' => {
                    nesting = nesting.checked_sub(1).ok_or("unbalanced expression")?;
                    if nesting == 0 && outer_close.is_none() {
                        outer_close = Some(index);
                    }
                }
                '+' | '-'
                    if nesting == 0
                        && index > 0
                        && !matches!(previous, None | Some('+' | '-' | '*' | '/' | '%' | '(')) =>
                {
                    add = Some((index, ch))
                }
                '*' | '/' | '%' if nesting == 0 => multiply = Some((index, ch)),
                _ => {}
            }
            if !ch.is_whitespace() {
                previous = Some(ch);
            }
        }
        if quote.is_some() || nesting != 0 {
            return Err("unbalanced expression");
        }
        if let Some((index, operator)) = add.or(multiply) {
            return Ok(Self::Binary(
                operator,
                Box::new(Self::parse(&source[..index], headers, depth + 1)?),
                Box::new(Self::parse(&source[index + 1..], headers, depth + 1)?),
            ));
        }
        if source.starts_with(['+', '-']) {
            return Ok(Self::Binary(
                source.chars().next().unwrap(),
                Box::new(Self::Number(0.0)),
                Box::new(Self::parse(&source[1..], headers, depth + 1)?),
            ));
        }
        if source.starts_with('(') && outer_close == Some(source.len() - 1) {
            return Self::parse(&source[1..source.len() - 1], headers, depth + 1);
        }
        if source.len() >= 2 && source.starts_with(['\'', '"']) {
            let delimiter = source.chars().next().unwrap();
            if source.ends_with(delimiter) && !source[1..source.len() - 1].contains(delimiter) {
                return Ok(Self::Literal(&source[1..source.len() - 1]));
            }
        }
        if let Some(open) = source.find('(')
            && outer_close == Some(source.len() - 1)
            && matches!(&source[..open], "upper" | "lower" | "trim" | "len")
        {
            return Ok(Self::Call(
                &source[..open],
                Box::new(Self::parse(
                    &source[open + 1..source.len() - 1],
                    headers,
                    depth + 1,
                )?),
            ));
        }
        Err("invalid or unsupported expression")
    }

    fn max_bytes(&self, row: &[String], current: usize) -> usize {
        match self {
            Self::Cell(index) => row[*index].len(),
            Self::Current => row[current].len(),
            Self::Literal(value) => value.len(),
            // Includes the sign and decimal expansion of subnormal f64 values.
            Self::Number(_) | Self::Binary(..) => 328,
            Self::Call("len", _) => 20,
            Self::Call("trim", argument) => argument.max_bytes(row, current),
            Self::Call(_, argument) => argument.max_bytes(row, current).saturating_mul(3),
        }
    }

    fn evaluate(&self, row: &[String], current: usize) -> Result<String, &'static str> {
        let number = |value: f64| {
            if value.is_finite() {
                Ok(value.to_string())
            } else {
                Err("non-finite arithmetic result")
            }
        };
        match self {
            Self::Cell(index) => Ok(row[*index].clone()),
            Self::Current => Ok(row[current].clone()),
            Self::Literal(value) => Ok((*value).into()),
            Self::Number(value) => number(*value),
            Self::Call(function, argument) => {
                let value = argument.evaluate(row, current)?;
                Ok(match *function {
                    "upper" => value.to_uppercase(),
                    "lower" => value.to_lowercase(),
                    "trim" => value.trim().to_string(),
                    "len" => value.chars().count().to_string(),
                    _ => unreachable!(),
                })
            }
            Self::Binary(operator, left, right) => {
                let left = left
                    .evaluate(row, current)?
                    .trim()
                    .parse::<f64>()
                    .map_err(|_| "expected a number")?;
                let right = right
                    .evaluate(row, current)?
                    .trim()
                    .parse::<f64>()
                    .map_err(|_| "expected a number")?;
                if matches!(operator, '/' | '%') && right == 0.0 {
                    return Err("division by zero");
                }
                number(match operator {
                    '+' => left + right,
                    '-' => left - right,
                    '*' => left * right,
                    '/' => left / right,
                    '%' => left % right,
                    _ => unreachable!(),
                })
            }
        }
    }
}

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let fail = |error: &str| err_out(&format!("xan transform: {error}\n"), 1);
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
            let (name, attached) = long
                .split_once('=')
                .map_or((long, None), |(name, value)| (name, Some(value)));
            (name, attached)
        } else {
            let name = match arg.as_bytes().get(1) {
                Some(b'h') => "help",
                Some(b'n') => "no-headers",
                Some(b'o') => "output",
                Some(b'd') => "delimiter",
                _ => return fail("unsupported option in bounded CSV profile"),
            };
            (name, (arg.len() > 2).then(|| &arg[2..]))
        };
        let value = match name {
            "help" | "no-headers" if attached.is_none() => "",
            "output" | "delimiter" => match attached.or_else(|| args.next().map(String::as_str)) {
                Some(value) => value,
                None => return fail(&format!("missing value for --{name}")),
            },
            _ => return fail("unsupported option in bounded CSV profile"),
        };
        if options.insert(name, value).is_some() {
            return fail(&format!("repeated option --{name}"));
        }
    }
    if options.contains_key("help") {
        return ok_out(HELP);
    }
    if !(2..=3).contains(&operands.len()) || operands[0].is_empty() {
        return fail("expected COLUMNS EXPRESSION [INPUT]");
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
    let text = match read_csv_input(&operands[2..], stdin, cwd, fs, budget) {
        Ok(text) => text,
        Err(error) => return fail(error.trim_end()),
    };
    if text.len() > budget.limits.max_input_bytes {
        return fail(&budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    // CSV cells and expression temporaries have overhead even when every cell is empty.
    let memory = budget.alloc_guard.scope();
    if let Err(error) = memory.reserve(
        text.len()
            .saturating_mul(64)
            .saturating_add(operands[1].len().saturating_mul(64)),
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
    let expression = match Expression::parse(&operands[1], &headers, 0) {
        Ok(expression) => expression,
        // With no records, there are no headers against which to resolve column names.
        Err(_) if rows.is_empty() => {
            return write_output("", options.get("output").copied(), cwd, fs, budget);
        }
        Err(error) => return fail(error),
    };
    for part in operands[0].split(',') {
        let part = part.trim().trim_start_matches('!');
        // Resolve every component, rather than silently dropping misspelled columns.
        if let Some((start, end)) = part.split_once(':') {
            for endpoint in [start, end] {
                if !endpoint.trim().is_empty()
                    && resolve_xan_col_endpoint(endpoint, &headers).is_none()
                {
                    return fail("unknown selected column");
                }
            }
        }
        let indices = resolve_xan_select_indices(part, &headers);
        if indices.is_empty() && !rows.is_empty() {
            return fail("unknown selected column");
        }
    }
    let mut selected = resolve_xan_select_indices(&operands[0], &headers);
    selected.sort_unstable();
    selected.dedup();
    let delimiter = match options.get("output").copied() {
        Some(path) if path.ends_with(".tsv") => '\t',
        Some(path) if path.ends_with(".psv") => '|',
        Some(path) if path.ends_with(".ssv") => ';',
        _ => ',',
    };
    let mut output = String::new();
    for (index, row) in rows.iter().enumerate() {
        if let Err(error) = budget.tick_iteration() {
            return fail(&error);
        }
        if row.len() != headers.len() {
            return fail("inconsistent field count");
        }
        let mut transformed = row.clone();
        let row_memory = budget.alloc_guard.scope();
        if no_headers || index > 0 {
            for &column in &selected {
                if let Err(error) = budget.tick_iteration() {
                    return fail(&error);
                }
                // Admit computed cells and their CSV-escaped copies before allocation.
                if let Err(error) =
                    row_memory.reserve(expression.max_bytes(row, column).saturating_mul(4))
                {
                    return fail(&error);
                }
                transformed[column] = match expression.evaluate(row, column) {
                    Ok(value) => value,
                    Err(error) => return fail(error),
                };
            }
        }
        let formatted = format_csv_row(&transformed, delimiter);
        if output.len().saturating_add(formatted.len()) > budget.remaining_output_bytes() {
            return fail(&budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        if let Err(error) = memory.reserve(formatted.len().saturating_mul(2)) {
            return fail(&error);
        }
        output.push_str(&formatted);
    }
    write_output(&output, options.get("output").copied(), cwd, fs, budget)
}

fn write_output(
    output: &str,
    path: Option<&str>,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    if let Some(path) = path.filter(|path| *path != "-") {
        let full = resolve_posix_path(cwd, path);
        if let Err(error) =
            write_operand(fs, budget, &full, output.as_bytes(), FuseCreateFlag::Write)
        {
            return err_out(
                &format!("xan: cannot write output file '{path}': {error}\n"),
                1,
            );
        }
        ok_out("")
    } else {
        ok_out(output)
    }
}
