use super::*;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let fail = |error: &str| err_out(&format!("xan unpivot: {error}\n"), 1);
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
                Some(b'N') => "name-column",
                Some(b'V') => "value-column",
                _ => return fail("unsupported option in bounded CSV profile"),
            };
            (name, (arg.len() > 2).then(|| &arg[2..]))
        };
        let value = match name {
            "help" | "no-headers" if attached.is_none() => "",
            "output" | "delimiter" | "name-column" | "value-column" => {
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
            "Usage: xan unpivot [options] COLUMNS [INPUT]\nAlias: xan pivot-longer\nStack selected columns in selection order; keep other columns in input order.\n-N, --name-column NAME   Column for original names (default: name)\n-V, --value-column NAME  Column for values (default: value)\n-n, --no-headers         Treat the first row as data; select by index\n-d, --delimiter BYTE    Input delimiter\n-o, --output PATH       Output file, or - for stdout\n",
        );
    }
    if !(1..=2).contains(&operands.len()) || operands[0].trim().is_empty() {
        return fail("expected COLUMNS [INPUT]");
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
    if (operands.len() == 1 || operands[1] == "-") && stdin.len() > budget.limits.max_input_bytes {
        return fail(&budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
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
    // Account for parsed cells, row copies, and CSV escaping before allocation.
    let input_memory = text.len().saturating_mul(128);
    let option_memory = options.values().fold(0usize, |total, value| {
        total.saturating_add(value.len().saturating_mul(64))
    });
    if let Err(error) = memory.reserve(input_memory.saturating_add(option_memory)) {
        return fail(&error);
    }
    let rows = parse_csv_rows(&text, detect_xan_delim(&text, delimiter));
    let headers = rows.first().map(Vec::as_slice).unwrap_or_default();
    let no_headers = options.contains_key("no-headers");
    let selection_headers = if no_headers {
        vec![String::new(); headers.len()]
    } else {
        headers.to_vec()
    };
    let spec = operands[0].trim();
    let mut selected = Vec::new();
    for part in spec.strip_prefix('!').unwrap_or(spec).split(',') {
        if let Err(error) = budget.tick_iteration() {
            return fail(&error);
        }
        // A range must not silently substitute an unknown endpoint with an edge.
        if let Some((start, end)) = part.split_once(':') {
            for endpoint in [start, end] {
                if !endpoint.trim().is_empty()
                    && resolve_xan_col_endpoint(endpoint.trim(), &selection_headers).is_none()
                {
                    return fail("unknown selected column");
                }
            }
        }
        if let Err(error) = memory.reserve(headers.len().saturating_mul(16)) {
            return fail(&error);
        }
        let indices = resolve_xan_select_indices(part, &selection_headers);
        if indices.is_empty() || indices.iter().any(|&index| index >= headers.len()) {
            return fail("unknown selected column");
        }
        selected.extend(indices);
    }
    let mut included = vec![false; headers.len()];
    for &index in &selected {
        included[index] = true;
    }
    if spec.starts_with('!') {
        selected = included
            .iter()
            .enumerate()
            .filter_map(|(index, &included)| (!included).then_some(index))
            .collect();
        included
            .iter_mut()
            .for_each(|included| *included = !*included);
    }
    let retained: Vec<usize> = included
        .iter()
        .enumerate()
        .filter_map(|(index, &included)| (!included).then_some(index))
        .collect();
    let delimiter = match options.get("output").copied() {
        Some(path) if path.ends_with(".tsv") => '\t',
        Some(path) if path.ends_with(".psv") => '|',
        Some(path) if path.ends_with(".ssv") => ';',
        _ => ',',
    };
    let mut output = String::new();
    let mut append = |row: &[String]| -> Result<(), String> {
        budget.tick_iteration()?;
        let formatted = format_csv_row(row, delimiter);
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
    if !no_headers {
        let mut row: Vec<String> = retained
            .iter()
            .map(|&index| headers[index].clone())
            .collect();
        row.push(options.get("name-column").copied().unwrap_or("name").into());
        row.push(
            options
                .get("value-column")
                .copied()
                .unwrap_or("value")
                .into(),
        );
        if let Err(error) = append(&row) {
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
        let mut unpivoted: Vec<String> = retained.iter().map(|&index| row[index].clone()).collect();
        for &index in &selected {
            unpivoted.truncate(retained.len());
            unpivoted.push(headers[index].clone());
            unpivoted.push(row[index].clone());
            if let Err(error) = append(&unpivoted) {
                return fail(&error);
            }
        }
    }
    if let Some(path) = options.get("output").copied().filter(|path| *path != "-") {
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
        ok_out(&output)
    }
}
