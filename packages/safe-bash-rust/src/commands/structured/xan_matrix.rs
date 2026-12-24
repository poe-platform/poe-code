use super::*;
use std::collections::HashMap;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
    let memory = budget.alloc_guard.scope();
    memory.reserve(args.iter().fold(0usize, |size, arg| {
        size.saturating_add(arg.len().saturating_mul(64))
    }))?;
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
                Some(b'w') => "weight",
                Some(b'U') => "undirected",
                Some(b's') => "select",
                Some(b'D') => "fill-diagonal",
                _ => return Err("unsupported option in bounded CSV profile".into()),
            };
            (name, (arg.len() > 2).then(|| &arg[2..]))
        };
        let value = match name {
            "help" | "no-headers" | "undirected" | "fill-diagonal" if attached.is_none() => "",
            "output" | "delimiter" | "weight" | "select" => attached
                .or_else(|| args.next().map(String::as_str))
                .ok_or_else(|| format!("missing value for --{name}"))?,
            _ => return Err("unsupported option in bounded CSV profile".into()),
        };
        if options.insert(name, value).is_some() {
            return Err(format!("repeated option --{name}"));
        }
    }
    if options.contains_key("help") {
        return Ok(ok_out(
            "Usage: xan matrix count|adj X Y [INPUT]\nxan matrix corr [INPUT]\n\
Count builds a rectangular matrix; adj shares both axes. Missing cells are empty.\n\
Options: -w/--weight COLUMN (count/adj), -U/--undirected (adj),\n\
         -s/--select COLUMNS, -D/--fill-diagonal (corr),\n\
         -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n\
The bivar mode is outside this bounded profile.\n",
        ));
    }
    let mode = operands.first().map(String::as_str).unwrap_or("");
    let file_start = match mode {
        "count" | "adj" if (3..=4).contains(&operands.len()) => 3,
        "corr" if (1..=2).contains(&operands.len()) => 1,
        _ => return Err("expected count|adj X Y [INPUT] or corr [INPUT]".into()),
    };
    let undirected = options.contains_key("undirected");
    if undirected && mode != "adj" {
        return Err("--undirected requires adj mode".into());
    }
    if (mode == "corr" && options.contains_key("weight"))
        || (mode != "corr"
            && (options.contains_key("select") || options.contains_key("fill-diagonal")))
    {
        return Err("option does not apply to this matrix mode".into());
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
        Some(_) => return Err("unsupported delimiter".into()),
        None => None,
    };
    let files = &operands[file_start..];
    if (files.is_empty() || files[0] == "-") && stdin.len() > budget.limits.max_input_bytes {
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let text = read_csv_input(files, stdin, cwd, fs, budget)?;
    // Parsed cells, axis indexes, sparse counts, numeric rows, and one output row.
    // No dense Cartesian matrix is retained: its size can be quadratic in input.
    memory.reserve(text.len().saturating_mul(256))?;
    budget.tick_iteration()?;
    let rows = parse_csv_rows(&text, detect_xan_delim(&text, delimiter));
    let headers = rows.first().cloned().unwrap_or_default();
    let no_headers = options.contains_key("no-headers");
    let selection_headers = if no_headers {
        vec![String::new(); headers.len()]
    } else {
        headers.clone()
    };
    let data = if no_headers {
        &rows[..]
    } else {
        rows.get(1..).unwrap_or_default()
    };
    for row in data {
        budget.tick_iteration()?;
        if row.len() != headers.len() {
            return Err("inconsistent CSV record width".into());
        }
    }
    let select = |spec: &str| -> Result<Vec<usize>, String> {
        let mut indices = Vec::new();
        for part in spec.split(',') {
            budget.tick_iteration()?;
            if let Some((start, end)) = part.split_once(':') {
                for endpoint in [start, end] {
                    if !endpoint.trim().is_empty()
                        && resolve_xan_col_endpoint(endpoint, &selection_headers).is_none()
                    {
                        return Err(format!("unknown selected column: {endpoint}"));
                    }
                }
            }
            let resolved = resolve_xan_select_indices(part, &selection_headers);
            if resolved.is_empty() || resolved.iter().any(|&index| index >= headers.len()) {
                return Err(format!("unknown selected column: {part}"));
            }
            memory.reserve(resolved.len().saturating_mul(std::mem::size_of::<usize>()))?;
            indices.extend(resolved);
        }
        Ok(indices)
    };
    let one = |spec: &str| -> Result<usize, String> {
        let selected = select(spec)?;
        if selected.len() != 1 {
            return Err("expected exactly one selected column".into());
        }
        Ok(selected[0])
    };
    let number = |value: &str| -> Result<f64, String> {
        value
            .parse::<f64>()
            .ok()
            .filter(|value| value.is_finite())
            .ok_or_else(|| format!("could not parse cell {value:?} as a finite float"))
    };
    let delimiter = match options.get("output").copied() {
        Some(path) if path.ends_with(".tsv") => '\t',
        Some(path) if path.ends_with(".psv") => '|',
        Some(path) if path.ends_with(".ssv") => ';',
        _ => ',',
    };
    let mut output = String::new();
    let mut append = |row: &[String]| -> Result<(), String> {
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
    if mode == "corr" {
        let selected = match options.get("select") {
            Some(spec) => select(spec)?,
            None => (0..headers.len()).collect(),
        };
        if selected.len() < 2 {
            return Err("less than 2 columns in selection".into());
        }
        memory.reserve(data.len().saturating_mul(selected.len()).saturating_mul(8))?;
        memory.reserve(
            selected
                .len()
                .saturating_mul(text.len().saturating_add(128)),
        )?;
        let values = data
            .iter()
            .map(|row| {
                selected
                    .iter()
                    .map(|&index| {
                        budget.tick_iteration()?;
                        number(&row[index])
                    })
                    .collect::<Result<Vec<_>, String>>()
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut header = vec![String::new()];
        header.extend(selected.iter().map(|&index| headers[index].clone()));
        append(&header)?;
        for (i, &index) in selected.iter().enumerate() {
            let mut row = vec![headers[index].clone()];
            for j in 0..selected.len() {
                budget.tick_iteration()?;
                if i == j {
                    row.push(
                        if options.contains_key("fill-diagonal") {
                            "1.0"
                        } else {
                            ""
                        }
                        .into(),
                    );
                    continue;
                }
                // Use the same pair orientation in both halves for identical rounding.
                let (left, right) = (i.min(j), i.max(j));
                let (mut mean_x, mut mean_y, mut xx, mut yy, mut xy) = (0.0, 0.0, 0.0, 0.0, 0.0);
                for (n, values) in values.iter().enumerate() {
                    budget.tick_iteration()?;
                    let (x, y) = (values[left], values[right]);
                    let (dx, dy) = (x - mean_x, y - mean_y);
                    mean_x += dx / (n + 1) as f64;
                    mean_y += dy / (n + 1) as f64;
                    xx += dx * (x - mean_x);
                    yy += dy * (y - mean_y);
                    xy += dx * (y - mean_y);
                }
                if ![mean_x, mean_y, xx, yy, xy]
                    .iter()
                    .all(|value| value.is_finite())
                {
                    return Err("non-finite correlation result".into());
                }
                row.push(if values.is_empty() {
                    if options.contains_key("fill-diagonal") {
                        "1.0".into()
                    } else {
                        String::new()
                    }
                } else if xx == yy && mean_x == mean_y && xx == xy {
                    "1".into()
                } else {
                    let count = values.len() as f64;
                    ((xy / count) / ((xx / count).sqrt() * (yy / count).sqrt())).to_string()
                });
            }
            append(&row)?;
        }
    } else {
        let left = one(&operands[1])?;
        let right = one(&operands[2])?;
        let weight = options.get("weight").map(|spec| one(spec)).transpose()?;
        let mut xs = Vec::new();
        let mut ys = Vec::new();
        let mut x_indices = HashMap::new();
        let mut y_indices = HashMap::new();
        let mut cells = HashMap::<(usize, usize), f64>::new();
        for row in data {
            budget.tick_iteration()?;
            let (mut a, mut b) = (row[left].as_str(), row[right].as_str());
            if undirected && a > b {
                std::mem::swap(&mut a, &mut b);
            }
            let x = *x_indices.entry(a).or_insert_with(|| {
                xs.push(a);
                xs.len() - 1
            });
            let y = if mode == "adj" {
                *x_indices.entry(b).or_insert_with(|| {
                    xs.push(b);
                    xs.len() - 1
                })
            } else {
                *y_indices.entry(b).or_insert_with(|| {
                    ys.push(b);
                    ys.len() - 1
                })
            };
            let value = weight.map_or(Ok(1.0), |index| number(&row[index]))?;
            let sum = cells.entry((x, y)).or_default();
            *sum += value;
            if !sum.is_finite() {
                return Err("non-finite matrix weight".into());
            }
        }
        if mode == "adj" {
            ys.clone_from(&xs);
        }
        let mut header = vec![String::new()];
        header.extend(xs.iter().map(|label| (*label).to_owned()));
        append(&header)?;
        for (y, label) in ys.iter().enumerate() {
            let mut row = vec![(*label).to_owned()];
            for x in 0..xs.len() {
                budget.tick_iteration()?;
                let value = cells
                    .get(&(x, y))
                    .or_else(|| if undirected { cells.get(&(y, x)) } else { None });
                row.push(value.map_or_else(String::new, ToString::to_string));
            }
            append(&row)?;
        }
    }
    if let Some(path) = options.get("output").filter(|path| **path != "-") {
        write_operand(
            fs,
            budget,
            &resolve_posix_path(cwd, path),
            output.as_bytes(),
            FuseCreateFlag::Write,
        )
        .map_err(|error| format!("cannot write output file '{path}': {error}"))?;
        Ok(ok_out(""))
    } else {
        Ok(ok_out(&output))
    }
}
