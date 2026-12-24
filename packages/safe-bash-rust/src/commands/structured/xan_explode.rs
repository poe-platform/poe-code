use super::*;

const HELP: &str = "Usage: xan explode [options] COLUMNS [INPUT]\n\
Split selected CSV cells into aligned rows (default separator: |).\n\
Options: --sep TEXT, --pad, -k/--keep, -D/--drop-empty,\n\
         -r/--rename CSV_NAMES, -S/--singularize, -n/--no-headers,\n\
         -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n\
Expression-based splitting is unsupported in this bounded profile.\n";

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let fail = |error: &str| err_out(&format!("xan explode: {error}\n"), 1);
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
                Some(b'o') => "output",
                Some(b'd') => "delimiter",
                Some(b'r') => "rename",
                Some(b'k') => "keep",
                Some(b'D') => "drop-empty",
                Some(b'S') => "singularize",
                _ => return fail("unsupported option in bounded CSV profile"),
            };
            (name, (arg.len() > 2).then(|| &arg[2..]))
        };
        let value = match name {
            "help" | "no-headers" | "keep" | "drop-empty" | "pad" | "singularize"
                if attached.is_none() =>
            {
                ""
            }
            "output" | "delimiter" | "sep" | "rename" => {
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
        return ok_out(HELP);
    }
    if !(1..=2).contains(&operands.len()) || operands[0].trim().is_empty() {
        return fail("expected COLUMNS [INPUT]");
    }
    let separator = options.get("sep").copied().unwrap_or("|");
    if separator.is_empty() {
        return fail("separator must not be empty");
    }
    if options.contains_key("rename") && options.contains_key("singularize") {
        return fail("--rename cannot be combined with --singularize");
    }
    let delimiter = match options.get("delimiter").copied() {
        Some("\\t") => '\t',
        Some(value)
            if value.len() == 1
                && value.is_ascii()
                && !matches!(value.as_bytes()[0], 0 | 10 | 13 | 34) =>
        {
            value.chars().next().unwrap()
        }
        Some(_) => return fail("unsupported delimiter"),
        None => file_delimiter(operands.get(1).map(String::as_str)),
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
    // Charge CSV cells, selection metadata and one expanded row before allocating them.
    // Splits borrow each input cell; expanded rows are never collected.
    let memory = budget.alloc_guard.scope();
    if let Err(error) = memory
        .reserve(
            text.len().saturating_mul(128).saturating_add(
                options
                    .get("rename")
                    .map_or(0, |names| names.len().saturating_mul(64)),
            ),
        )
        .and_then(|()| budget.check_cancelled())
    {
        return fail(&error);
    }
    let rows = parse_csv_rows(&text, delimiter);
    let no_headers = options.contains_key("no-headers");
    let headers = if no_headers {
        rows.first()
            .map(|row| vec![String::new(); row.len()])
            .unwrap_or_default()
    } else {
        rows.first().cloned().unwrap_or_default()
    };
    let mut selected = Vec::new();
    if !rows.is_empty() {
        let selection = operands[0].trim();
        let (invert, selection) = selection
            .strip_prefix('!')
            .map_or((false, selection), |selection| (true, selection));
        for part in selection.split(',') {
            if let Err(error) = budget.tick_iteration() {
                return fail(&error);
            }
            for endpoint in part.split([':', '[', ']']) {
                if endpoint.trim().parse::<isize>() == Ok(isize::MIN) {
                    return fail("unknown selected column");
                }
            }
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
            if indices.is_empty() {
                return fail("unknown selected column");
            }
            for index in indices {
                if let Err(error) = budget.tick_iteration() {
                    return fail(&error);
                }
                if !selected.contains(&index) {
                    selected.push(index);
                }
            }
        }
        if invert {
            selected = (0..headers.len())
                .filter(|index| !selected.contains(index))
                .collect();
        }
        if selected.is_empty() {
            return fail("expected a non-empty column selection");
        }
    }
    let renamed = options
        .get("rename")
        .map(|names| parse_csv_rows(names, ','));
    if let Some(names) = &renamed
        && !rows.is_empty()
        && (names.len() != 1 || names[0].len() != selected.len())
    {
        return fail("rename count must match selected columns");
    }
    let mut mask = vec![None; headers.len()];
    for (position, &column) in selected.iter().enumerate() {
        mask[column] = Some(position);
    }
    let output_path = options.get("output").copied();
    let output_delimiter = file_delimiter(output_path);
    let mut output = String::new();
    let mut emit = |row: &[String]| -> Result<(), String> {
        budget.tick_iteration()?;
        let formatted = format_csv_row(row, output_delimiter);
        if output.len().saturating_add(formatted.len()) > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        memory.reserve(formatted.len().saturating_mul(2))?;
        output.push_str(&formatted);
        Ok(())
    };
    if !no_headers && !rows.is_empty() {
        let mut row = Vec::new();
        for (index, name) in headers.iter().enumerate() {
            if let Some(position) = mask[index] {
                if options.contains_key("keep") {
                    row.push(name.clone());
                }
                row.push(if let Some(names) = &renamed {
                    names[0][position].clone()
                } else if options.contains_key("singularize") {
                    if let Some(stem) = name.strip_suffix("ies") {
                        format!("{stem}y")
                    } else if let Some(stem) = name.strip_suffix("oes") {
                        format!("{stem}o")
                    } else {
                        name.strip_suffix('s').unwrap_or(name).to_string()
                    }
                } else {
                    name.clone()
                });
            } else {
                row.push(name.clone());
            }
        }
        if let Err(error) = emit(&row) {
            return fail(&error);
        }
    }
    for row in rows.iter().skip(usize::from(!no_headers)) {
        if let Err(error) = budget.tick_iteration() {
            return fail(&error);
        }
        if row.len() != headers.len() {
            return fail("inconsistent field count");
        }
        if options.contains_key("drop-empty")
            && selected.iter().all(|&column| row[column].is_empty())
        {
            continue;
        }
        let mut splits: Vec<_> = selected
            .iter()
            .map(|&column| row[column].split(separator))
            .collect();
        loop {
            let parts: Vec<_> = splits.iter_mut().map(Iterator::next).collect();
            if parts.iter().all(Option::is_none) {
                break;
            }
            if !options.contains_key("pad") && parts.iter().any(Option::is_none) {
                return fail("inconsistent exploded length across columns (use --pad)");
            }
            let mut expanded = Vec::new();
            for (index, cell) in row.iter().enumerate() {
                if let Some(position) = mask[index] {
                    if options.contains_key("keep") {
                        expanded.push(cell.clone());
                    }
                    expanded.push(parts[position].unwrap_or("").to_string());
                } else {
                    expanded.push(cell.clone());
                }
            }
            if let Err(error) = emit(&expanded) {
                return fail(&error);
            }
        }
    }
    if let Err(error) = budget.check_cancelled() {
        return fail(&error);
    }
    if let Some(path) = output_path.filter(|path| *path != "-") {
        if let Err(error) = write_operand(
            fs,
            budget,
            &resolve_posix_path(cwd, path),
            output.as_bytes(),
            FuseCreateFlag::Write,
        ) {
            return err_out(
                &format!("xan: cannot write output file '{path}': {error}\n"),
                1,
            );
        }
        ok_out("")
    } else {
        BuiltinOutcome {
            stdout: output,
            stderr: String::new(),
            exit_code: 0,
        }
    }
}

fn file_delimiter(path: Option<&str>) -> char {
    match path {
        Some(path) if path.ends_with(".tsv") => '\t',
        Some(path) if path.ends_with(".psv") => '|',
        Some(path) if path.ends_with(".ssv") => ';',
        _ => ',',
    }
}
