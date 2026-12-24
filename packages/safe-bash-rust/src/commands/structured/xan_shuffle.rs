use super::*;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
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
        let mut flags = Vec::new();
        if let Some(long) = arg.strip_prefix("--") {
            flags.push(
                long.split_once('=')
                    .map_or((long, None), |(k, v)| (k, Some(v))),
            );
        } else {
            for (offset, letter) in arg[1..].char_indices() {
                let name = match letter {
                    'h' => "help",
                    'n' => "no-headers",
                    'd' => "delimiter",
                    'o' => "output",
                    _ => return Err(format!("unknown option -{letter}")),
                };
                if matches!(name, "delimiter" | "output") {
                    let suffix = &arg[offset + 2..];
                    flags.push((name, (!suffix.is_empty()).then_some(suffix)));
                    break;
                }
                flags.push((name, None));
            }
        }
        for (name, inline) in flags {
            let value = match name {
                "help" | "no-headers" => {
                    if inline.is_some() {
                        return Err(format!("option --{name} takes no value"));
                    }
                    "true"
                }
                "delimiter" | "output" => inline
                    .or_else(|| args.next().map(String::as_str))
                    .ok_or_else(|| format!("missing value for --{name}"))?,
                _ => return Err(format!("unsupported option --{name}")),
            };
            if options.insert(name, value).is_some() {
                return Err(format!("repeated option --{name}"));
            }
        }
    }
    if options.contains_key("help") {
        return Ok(ok_out(
            "Shuffle CSV data rows in memory, preserving the header.\nUsage: xan shuffle [options] [<input>]\nOptions: -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH\nInput, output, memory and work obey shell limits. --seed and --external are unsupported.\n",
        ));
    }
    if files.len() > 1 {
        return Err("expected at most one input file".into());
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
    if (files.is_empty() || files[0] == "-") && stdin.len() > budget.limits.max_input_bytes {
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let text = read_csv_input(&files, stdin, cwd, fs, budget)?;
    if text.len() > budget.limits.max_input_bytes {
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let file_delimiter = |path: Option<&str>| match path.map(|p| p.strip_suffix(".gz").unwrap_or(p))
    {
        Some(path) if path.ends_with(".tsv") || path.ends_with(".tab") => '\t',
        Some(path) if path.ends_with(".ssv") || path.ends_with(".scsv") => ';',
        Some(path) if path.ends_with(".psv") => '|',
        _ => ',',
    };
    let delimiter = delimiter.unwrap_or_else(|| file_delimiter(files.first().map(String::as_str)));
    // Admit CSV strings, row/cell vectors and their capacity growth before parsing.
    let input_memory = text
        .len()
        .saturating_mul(4)
        .saturating_add(
            text.chars()
                .filter(|&ch| ch == delimiter || ch == '\n')
                .count()
                .saturating_add(1)
                .saturating_mul(std::mem::size_of::<String>() * 8),
        )
        .saturating_add(4096);
    let memory = budget.alloc_guard.scope();
    memory
        .reserve(input_memory)
        .map_err(|error| budget.record_exceeded(error))?;
    let mut rows = Vec::new();
    let mut width = None;
    for row in csvkit_records::records(&text, delimiter, '"', false, 0) {
        budget.tick_loop()?;
        let row = row?;
        if row.is_empty() {
            continue;
        }
        if let Some(width) = width {
            if row.len() != width {
                return Err(format!(
                    "found record with {} fields, expected {width} fields",
                    row.len()
                ));
            }
        } else {
            width = Some(row.len());
        }
        rows.push(row);
    }
    let start = usize::from(!options.contains_key("no-headers") && !rows.is_empty());
    let data = &mut rows[start..];
    let mut random = [0u8; 4096];
    let mut offset = random.len();
    // Fisher-Yates with rejection sampling avoids modulo bias.
    for index in (1..data.len()).rev() {
        let size = (index + 1) as u64;
        let threshold = size.wrapping_neg() % size;
        loop {
            budget.tick_loop()?;
            if offset == random.len() {
                crate::vfs::memory::fill_random(&mut random)?;
                offset = 0;
            }
            let value = u64::from_le_bytes(random[offset..offset + 8].try_into().unwrap());
            offset += 8;
            if value >= threshold {
                data.swap(index, (value % size) as usize);
                break;
            }
        }
    }
    let out_file = options.get("output").copied().filter(|path| *path != "-");
    let out_delimiter = file_delimiter(out_file);
    let mut output = String::new();
    for row in rows {
        budget.tick_loop()?;
        let upper_size = row.iter().fold(row.len().saturating_add(2), |n, cell| {
            n.saturating_add(cell.len().saturating_mul(2).saturating_add(2))
        });
        memory
            .reserve(upper_size.saturating_mul(4))
            .map_err(|error| budget.record_exceeded(error))?;
        let encoded = if row.len() == 1 && row[0].is_empty() {
            "\"\"\n".into()
        } else {
            format_csv_row(&row, out_delimiter)
        };
        if output.len().saturating_add(encoded.len()) > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        output.push_str(&encoded);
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
