use super::*;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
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
        let mut flags = Vec::new();
        if let Some(long) = arg.strip_prefix("--") {
            let (name, value) = long
                .split_once('=')
                .map_or((long, None), |(k, v)| (k, Some(v)));
            flags.push((name, value));
        } else {
            for (offset, letter) in arg[1..].char_indices() {
                let name = match letter {
                    'h' => "help",
                    'n' => "no-headers",
                    'P' => "pluralize",
                    'd' => "delimiter",
                    'o' => "output",
                    'r' => "rename",
                    _ => return Err(format!("unknown option -{letter}")),
                };
                if matches!(name, "delimiter" | "output" | "rename") {
                    let suffix = &arg[offset + 2..];
                    flags.push((name, (!suffix.is_empty()).then_some(suffix)));
                    break;
                }
                flags.push((name, None));
            }
        }
        for (name, inline) in flags {
            let value = match name {
                "help" | "no-headers" | "pluralize" => {
                    if inline.is_some() {
                        return Err(format!("option --{name} takes no value"));
                    }
                    "true"
                }
                "delimiter" | "output" | "rename" | "sep" | "cmp" => inline
                    .or_else(|| args.next().map(String::as_str))
                    .ok_or_else(|| format!("missing value for --{name}"))?,
                _ => return Err(format!("unknown option --{name}")),
            };
            if options.insert(name, value).is_some() {
                return Err(format!("repeated option --{name}"));
            }
        }
    }
    if options.contains_key("help") {
        return Ok(ok_out(
            "Merge consecutive CSV rows, joining selected columns.\nUsage: xan implode [options] <columns> [<input>]\nOptions: --sep TEXT, --cmp COLUMNS, -r/--rename NAMES, -P/--pluralize,\n         -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH\n",
        ));
    }
    if operands.is_empty() || operands.len() > 2 {
        return Err("expected columns and at most one input file".into());
    }
    if options.contains_key("pluralize") && options.contains_key("rename") {
        return Err("-P/--plural cannot work with -r/--rename!".into());
    }
    let delimiter = match options.get("delimiter").copied() {
        None => None,
        Some("\\t") => Some('\t'),
        Some(value)
            if value.len() == 1
                && matches!(value.as_bytes()[0], 1..=127)
                && !matches!(value.as_bytes()[0], b'\n' | b'\r' | b'"') =>
        {
            value.chars().next()
        }
        Some(_) => return Err("delimiter must be a single ASCII character".into()),
    };
    let text = read_csv_input(&operands[1..], stdin, cwd, fs, budget)?;
    if text.len() > budget.limits.max_input_bytes {
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let delimiter = detect_xan_delim(&text, delimiter);
    // Admit input and CSV cell storage before parsing. Only the current group is retained.
    let input_memory = text.len().saturating_mul(4).saturating_add(
        text.chars()
            .filter(|&ch| ch == delimiter)
            .count()
            .saturating_add(1)
            .saturating_mul(std::mem::size_of::<String>() * 4),
    );
    let check_memory = |bytes: usize| {
        if input_memory.saturating_add(bytes) > budget.limits.max_memory_bytes {
            Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxMemoryBytes",
                budget.limits.max_memory_bytes,
            )))
        } else {
            budget.check_cancelled()
        }
    };
    check_memory(0)?;
    let mut records = csvkit_records::records(&text, delimiter, '"', false, 0)
        .filter(|row| !matches!(row, Ok(cells) if cells.is_empty()));
    let mut output = String::new();
    let out_file = options.get("output").copied().filter(|path| *path != "-");
    let out_delimiter = match out_file {
        Some(path) if path.ends_with(".tsv") => '\t',
        Some(path) if path.ends_with(".psv") => '|',
        Some(path) if path.ends_with(".ssv") => ';',
        _ => ',',
    };
    let emit = |row: &[String], output: &mut String| -> Result<(), String> {
        let upper_size = row.iter().fold(row.len().saturating_add(2), |n, cell| {
            n.saturating_add(cell.len().saturating_mul(2).saturating_add(2))
        });
        check_memory(
            output
                .len()
                .saturating_mul(2)
                .saturating_add(upper_size.saturating_mul(2)),
        )?;
        let encoded = if row.len() == 1 && row[0].is_empty() {
            "\"\"\n".into()
        } else {
            format_csv_row(row, out_delimiter)
        };
        if output.len().saturating_add(encoded.len()) > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        output.push_str(&encoded);
        Ok(())
    };
    if let Some(first) = records.next().transpose()? {
        let no_headers = options.contains_key("no-headers");
        let mut headers = if no_headers {
            (0..first.len()).map(|i| i.to_string()).collect()
        } else {
            first.clone()
        };
        let mut selected = selection(&operands[0], &headers)?;
        let compared = if let Some(spec) = options.get("cmp") {
            selection(spec, &headers)?
        } else {
            (0..headers.len())
                .filter(|i| !selected.contains(i))
                .collect()
        };
        if let Some(names) = options.get("rename") {
            let names = parse_csv_rows(names, ',');
            let names = names.first().ok_or("empty renamed columns")?;
            if names.len() != selected.len() {
                return Err(format!(
                    "Renamed columns alignment error. Expected {} names and got {}.",
                    selected.len(),
                    names.len()
                ));
            }
            for (&index, name) in selected.iter().zip(names) {
                headers[index] = name.clone();
            }
        }
        selected.sort_unstable();
        selected.dedup();
        if options.contains_key("pluralize") {
            for &index in &selected {
                if headers[index].ends_with('y') {
                    headers[index].pop();
                    headers[index].push_str("ies");
                } else if headers[index].ends_with('o') {
                    headers[index].push_str("es");
                } else {
                    headers[index].push('s');
                }
            }
        }
        if !no_headers {
            emit(&headers, &mut output)?;
        }
        let sep = options.get("sep").copied().unwrap_or("|");
        let mut previous: Option<Vec<String>> = None;
        let mut merged: Vec<String> = Vec::new();
        let mut merged_bytes = 0usize;
        for row in no_headers.then_some(Ok(first)).into_iter().chain(records) {
            budget.check_cancelled()?;
            let row = row?;
            if row.len() != headers.len() {
                return Err(format!(
                    "found record with {} fields, expected {} fields",
                    row.len(),
                    headers.len()
                ));
            }
            if previous
                .as_ref()
                .is_some_and(|prev| compared.iter().all(|&i| prev[i] == row[i]))
            {
                for &index in &selected {
                    merged_bytes = merged_bytes
                        .saturating_add(sep.len())
                        .saturating_add(row[index].len());
                    check_memory(
                        merged_bytes
                            .saturating_mul(4)
                            .saturating_add(output.len().saturating_mul(2)),
                    )?;
                    merged[index].push_str(sep);
                    merged[index].push_str(&row[index]);
                }
            } else {
                if let Some(mut prev) = previous.take() {
                    for &index in &selected {
                        prev[index] = std::mem::take(&mut merged[index]);
                    }
                    emit(&prev, &mut output)?;
                }
                merged_bytes = row.iter().map(String::len).sum();
                check_memory(
                    merged_bytes
                        .saturating_mul(4)
                        .saturating_add(output.len().saturating_mul(2)),
                )?;
                merged = row.clone();
            }
            previous = Some(row);
        }
        if let Some(mut prev) = previous {
            for &index in &selected {
                prev[index] = std::mem::take(&mut merged[index]);
            }
            emit(&prev, &mut output)?;
        }
    }
    if let Some(path) = out_file {
        write_operand(
            fs,
            budget,
            &resolve_posix_path(cwd, path),
            output.as_bytes(),
            FuseCreateFlag::Write,
        )
        .map_err(|error| format!("cannot write output file '{path}': {error}"))?;
        output.clear();
    }
    Ok(BuiltinOutcome {
        stdout: output,
        stderr: String::new(),
        exit_code: 0,
    })
}

fn selection(spec: &str, headers: &[String]) -> Result<Vec<usize>, String> {
    for part in spec.trim_start_matches('!').split(',') {
        for endpoint in part.split(':') {
            let endpoint = endpoint.trim();
            if !endpoint.is_empty()
                && !endpoint.contains('*')
                && resolve_xan_col_endpoint(endpoint, headers).is_none()
            {
                return Err(format!("unknown column: {endpoint}"));
            }
        }
    }
    let selected = resolve_xan_select_indices(spec, headers);
    if selected.is_empty() {
        return Err("empty column selection".into());
    }
    Ok(selected)
}
