use super::*;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let fail = |error: &str| err_out(&format!("xan fill: {error}\n"), 1);
    let mut options = BTreeMap::new();
    let mut files = Vec::new();
    let mut positional = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if !positional && arg == "--" {
            positional = true;
            continue;
        }
        if positional || !arg.starts_with('-') || arg == "-" {
            files.push(arg.clone());
            continue;
        }
        let (name, attached) = if let Some(long) = arg.strip_prefix("--") {
            long.split_once('=')
                .map_or((long, None), |(name, value)| (name, Some(value)))
        } else {
            let name = match arg.as_bytes().get(1) {
                Some(b'h') => "help",
                Some(b'n') => "no-headers",
                Some(b's') => "select",
                Some(b'v') => "value",
                Some(b'o') => "output",
                Some(b'd') => "delimiter",
                _ => return fail("unsupported option in bounded CSV profile"),
            };
            (name, (arg.len() > 2).then(|| &arg[2..]))
        };
        let value = match name {
            "help" | "no-headers" if attached.is_none() => "",
            "select" | "value" | "output" | "delimiter" => {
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
            "Usage: xan fill [options] [INPUT]\n\
Fill empty CSV cells with the last nonempty value in their column.\n\
Options: -s/--select COLUMNS, -v/--value VALUE (constant instead of forward fill),\n\
         -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n",
        );
    }
    if files.len() > 1 {
        return fail("expected at most one input file");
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
    let text = match read_csv_input(&files, stdin, cwd, fs, budget) {
        Ok(text) => text,
        Err(error) => return fail(error.trim_end()),
    };
    if text.len() > budget.limits.max_input_bytes {
        return fail(&budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    // Account for parsed cells, row vectors, and the per-column fill state.
    let memory = budget.alloc_guard.scope();
    if let Err(error) = memory.reserve(text.len().saturating_mul(128)) {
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
    let mut selected = vec![!options.contains_key("select"); headers.len()];
    if let Some(selection) = options.get("select") {
        if selection.is_empty() {
            return fail("empty column selection");
        }
        // Check every component: the shared selector otherwise drops unknown names.
        for part in selection.split(',') {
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
        for index in resolve_xan_select_indices(selection, &headers) {
            if let Some(cell) = selected.get_mut(index) {
                *cell = true;
            }
        }
    }
    let delimiter = match options.get("output").copied() {
        Some(path) if path.ends_with(".tsv") => "\t",
        Some(path) if path.ends_with(".psv") => "|",
        Some(path) if path.ends_with(".ssv") => ";",
        _ => ",",
    };
    let mut previous = vec![""; headers.len()];
    let mut output = String::new();
    let mut append = |part: &str| -> Result<(), String> {
        if output.len().saturating_add(part.len()) > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        // String growth can retain up to twice the requested capacity.
        memory.reserve(part.len().saturating_mul(2))?;
        output.push_str(part);
        Ok(())
    };
    for (index, row) in rows.iter().enumerate() {
        if let Err(error) = budget.tick_iteration() {
            return fail(&error);
        }
        if row.len() != headers.len() {
            return fail("inconsistent field count");
        }
        for (column, original) in row.iter().enumerate() {
            if let Err(error) = budget.tick_iteration() {
                return fail(&error);
            }
            let mut cell = original.as_str();
            if (no_headers || index > 0) && selected[column] {
                if cell.is_empty() {
                    cell = options.get("value").copied().unwrap_or(previous[column]);
                } else {
                    previous[column] = cell;
                }
            }
            let written = (|| {
                if column > 0 {
                    append(delimiter)?;
                }
                if cell.contains(delimiter)
                    || cell.contains(['"', '\n', '\r'])
                    || (row.len() == 1 && cell.is_empty())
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
                Ok::<(), String>(())
            })();
            if let Err(error) = written {
                return fail(&error);
            }
        }
        if let Err(error) = append("\n") {
            return fail(&error);
        }
    }
    if let Some(path) = options.get("output").filter(|path| **path != "-") {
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
