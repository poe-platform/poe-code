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
            flags.push(
                long.split_once('=')
                    .map_or((long, None), |(k, v)| (k, Some(v))),
            );
        } else {
            for (offset, letter) in arg[1..].char_indices() {
                let name = match letter {
                    'h' => "help",
                    'n' => "no-headers",
                    'f' => "format",
                    'D' => "degrees",
                    'U' => "undirected",
                    'S' => "simple",
                    'd' => "delimiter",
                    'o' => "output",
                    _ => return Err(format!("unknown option -{letter}")),
                };
                if matches!(name, "delimiter" | "output" | "format") {
                    let suffix = &arg[offset + 2..];
                    flags.push((name, (!suffix.is_empty()).then_some(suffix)));
                    break;
                }
                flags.push((name, None));
            }
        }
        for (name, inline) in flags {
            let value = match name {
                "help" | "no-headers" | "degrees" | "undirected" | "simple" | "minify" => {
                    if inline.is_some() {
                        return Err(format!("option --{name} takes no value"));
                    }
                    "true"
                }
                "delimiter" | "output" | "format" => inline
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
            "Build a bounded graph from CSV.\nUsage: xan network edgelist [options] <source> <target> [<input>]\n       xan network nodelist [options] <node> [<input>]\nOptions: -f/--format json|nodelist, -D/--degrees, -U/--undirected,\n         -S/--simple, --minify, -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH\nOther network modes, formats and options are unsupported.\n",
        ));
    }
    let columns = match operands.first().map(String::as_str) {
        Some("edgelist") => 2,
        Some("nodelist") => 1,
        _ => return Err("supported network modes: edgelist, nodelist".into()),
    };
    if operands.len() < columns + 1 || operands.len() > columns + 2 {
        return Err(format!(
            "expected {columns} column selections and at most one input file"
        ));
    }
    let format = options.get("format").copied().unwrap_or("json");
    let csv = match format {
        "json" => false,
        "nodes" | "nodelist" => true,
        _ => return Err("supported network formats: json, nodelist".into()),
    };
    let degrees = options.contains_key("degrees");
    let undirected = options.contains_key("undirected");
    if degrees && !csv {
        return Err("-D/--degrees is only relevant with -f nodelist!".into());
    }
    if csv && options.contains_key("minify") {
        return Err("--minify is only relevant with -f json!".into());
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
    let files = &operands[columns + 1..];
    let limit = |name, value| budget.record_exceeded(crate::ShellLimits::limit_error(name, value));
    if (files.is_empty() || files[0] == "-") && stdin.len() > budget.limits.max_input_bytes {
        return Err(limit("maxInputBytes", budget.limits.max_input_bytes));
    }
    let text = read_csv_input(files, stdin, cwd, fs, budget)?;
    if text.len() > budget.limits.max_input_bytes {
        return Err(limit("maxInputBytes", budget.limits.max_input_bytes));
    }
    let file_delimiter = |path: Option<&str>| match path.map(|p| p.strip_suffix(".gz").unwrap_or(p))
    {
        Some(path) if path.ends_with(".tsv") || path.ends_with(".tab") => '\t',
        Some(path) if path.ends_with(".ssv") || path.ends_with(".scsv") => ';',
        Some(path) if path.ends_with(".psv") => '|',
        _ => ',',
    };
    let delimiter = delimiter.unwrap_or_else(|| file_delimiter(files.first().map(String::as_str)));
    let memory = budget.alloc_guard.scope();
    let reserve = |bytes| {
        memory
            .reserve(bytes)
            .map_err(|_| limit("maxMemoryBytes", budget.limits.max_memory_bytes))
    };
    // Include CSV cell/row capacities and the input copies before parsing.
    reserve(
        text.len().saturating_mul(4).saturating_add(
            text.chars()
                .filter(|&ch| ch == delimiter || ch == '\n')
                .count()
                .saturating_add(1)
                .saturating_mul(std::mem::size_of::<String>() * 8),
        ),
    )?;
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
    let no_headers = options.contains_key("no-headers");
    let headers = if no_headers {
        (0..width.unwrap_or(0)).map(|i| i.to_string()).collect()
    } else {
        rows.first().cloned().unwrap_or_default()
    };
    let select = |spec: &str| -> Result<usize, String> {
        for part in spec.trim_start_matches('!').split(',') {
            for endpoint in part.split(':') {
                let endpoint = endpoint.trim();
                if endpoint.parse::<isize>().is_ok_and(|n| n == isize::MIN)
                    || (!endpoint.is_empty()
                        && !endpoint.contains('*')
                        && resolve_xan_col_endpoint(endpoint, &headers).is_none())
                {
                    return Err(format!("unknown column: {endpoint}"));
                }
            }
        }
        let selected = resolve_xan_select_indices(spec, &headers);
        if selected.len() != 1 {
            return Err(format!("expected exactly one column: {spec}"));
        }
        Ok(selected[0])
    };
    let left = select(&operands[1])?;
    let right = (columns == 2).then(|| select(&operands[2])).transpose()?;
    let rows = &rows[usize::from(!no_headers)..];
    let attributes: Vec<_> = (0..headers.len())
        .filter(|&i| i != left && Some(i) != right)
        .collect();
    // Upstream infers each attribute from its first 64 records. Empty cells
    // remain empty strings; integers outside JSON's safe range remain strings.
    let types: Vec<_> = attributes
        .iter()
        .map(|&i| {
            rows.iter()
                .take(64)
                .fold(0, |kind, row| kind.max(attribute_type(&row[i])))
        })
        .collect();
    let attribute_values = |row: &[String]| -> Vec<(String, JVal)> {
        attributes
            .iter()
            .zip(&types)
            .map(|(&i, &kind)| {
                let value = &row[i];
                let number = match kind {
                    1 => value
                        .parse::<i64>()
                        .ok()
                        .filter(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
                        .map(|n| n as f64),
                    2 => value.parse::<f64>().ok(),
                    _ => None,
                };
                (
                    headers[i].clone(),
                    match number {
                        Some(n) if n.is_finite() => JVal::Number(n, None),
                        Some(_) => JVal::Null,
                        None => JVal::Str(value.clone()),
                    },
                )
            })
            .collect()
    };
    struct Node<'a> {
        key: &'a str,
        row: usize,
        incoming: usize,
        outgoing: usize,
    }
    let mut nodes: Vec<Node<'_>> = Vec::new();
    let mut index = std::collections::HashMap::new();
    let mut pairs = std::collections::HashSet::new();
    let mut edges = Vec::new();
    let mut loops = false;
    let mut multi = false;
    let mut graph_bytes = 0usize;
    let header_bytes = headers.iter().map(String::len).sum::<usize>();
    for (r, row) in rows.iter().enumerate() {
        budget.tick_loop()?;
        // Admit keys, hash tables, attributes and JSON tree capacity growth.
        let bytes = row
            .iter()
            .map(String::len)
            .sum::<usize>()
            .saturating_add(header_bytes)
            .saturating_mul(4)
            .saturating_add(row.len().saturating_mul(256))
            .saturating_add(512);
        reserve(bytes)?;
        graph_bytes = graph_bytes.saturating_add(bytes);
        for column in std::iter::once(left).chain(right) {
            let next = nodes.len();
            let id = *index.entry(row[column].as_str()).or_insert_with(|| {
                nodes.push(Node {
                    key: &row[column],
                    row: r,
                    incoming: 0,
                    outgoing: 0,
                });
                next
            });
            if right.is_none() {
                nodes[id].row = r;
            }
        }
        if let Some(right) = right {
            let mut source = index[row[left].as_str()];
            let mut target = index[row[right].as_str()];
            nodes[source].outgoing += 1;
            nodes[target].incoming += 1;
            loops |= source == target;
            if undirected && source > target {
                std::mem::swap(&mut source, &mut target);
            }
            if !csv {
                if !options.contains_key("simple") && !pairs.insert((source, target)) {
                    multi = true;
                }
                let mut edge = vec![
                    ("source".into(), JVal::Str(nodes[source].key.into())),
                    ("target".into(), JVal::Str(nodes[target].key.into())),
                ];
                if undirected {
                    edge.push(("undirected".into(), JVal::Bool(true)));
                }
                if !attributes.is_empty() {
                    edge.push(("attributes".into(), JVal::Object(attribute_values(row))));
                }
                edges.push(JVal::Object(edge));
            }
        }
    }
    let out_file = options.get("output").copied().filter(|path| *path != "-");
    let mut output = String::new();
    if csv {
        let delimiter = file_delimiter(out_file);
        let mut emit = |row: Vec<String>| -> Result<(), String> {
            budget.tick_loop()?;
            let upper_size = row.iter().fold(row.len() + 2, |n, cell| {
                n.saturating_add(cell.len().saturating_mul(2).saturating_add(2))
            });
            reserve(upper_size.saturating_mul(4))?;
            let encoded = if row.len() == 1 && row[0].is_empty() {
                "\"\"\n".into()
            } else {
                format_csv_row(&row, delimiter)
            };
            if output.len().saturating_add(encoded.len()) > budget.remaining_output_bytes() {
                return Err(limit("maxOutputBytes", budget.limits.max_output_bytes));
            }
            output.push_str(&encoded);
            Ok(())
        };
        let mut header = vec!["node".into()];
        if right.is_none() {
            header.extend(attributes.iter().map(|&i| headers[i].clone()));
        }
        if degrees {
            header.push("degree".into());
            if !undirected {
                header.extend(["in_degree".into(), "out_degree".into()]);
            }
        }
        emit(header)?;
        for node in nodes {
            let mut row = vec![node.key.into()];
            if right.is_none() {
                row.extend(attribute_values(&rows[node.row]).into_iter().map(|(_, v)| {
                    if matches!(v, JVal::Null) {
                        String::new()
                    } else {
                        v.to_raw_string(true, false)
                    }
                }));
            }
            if degrees {
                row.push((node.incoming + node.outgoing).to_string());
                if !undirected {
                    row.extend([node.incoming.to_string(), node.outgoing.to_string()]);
                }
            }
            emit(row)?;
        }
    } else {
        let mut json_nodes = Vec::new();
        for node in nodes {
            budget.tick_loop()?;
            let mut entries = vec![("key".into(), JVal::Str(node.key.into()))];
            if right.is_none() && !attributes.is_empty() {
                entries.push((
                    "attributes".into(),
                    JVal::Object(attribute_values(&rows[node.row])),
                ));
            }
            json_nodes.push(JVal::Object(entries));
        }
        let graph = JVal::Object(vec![
            (
                "options".into(),
                JVal::Object(vec![
                    ("allowSelfLoops".into(), JVal::Bool(loops)),
                    ("multi".into(), JVal::Bool(multi)),
                    (
                        "type".into(),
                        JVal::Str(if undirected { "undirected" } else { "directed" }.into()),
                    ),
                ]),
            ),
            ("nodes".into(), JVal::Array(json_nodes)),
            ("edges".into(), JVal::Array(edges)),
        ]);
        // Escaping can expand a byte into six characters; include indentation
        // and both the output buffer's capacity and transient formatting storage.
        reserve(
            graph_bytes
                .saturating_add(512)
                .saturating_mul(6)
                .min(budget.remaining_output_bytes())
                .saturating_mul(2),
        )?;
        let mut remaining = budget
            .remaining_output_bytes()
            .checked_sub(1)
            .ok_or_else(|| limit("maxOutputBytes", budget.limits.max_output_bytes))?;
        JsonFormat {
            indent: if options.contains_key("minify") {
                ""
            } else {
                "  "
            },
            strings: JsonStrings::JavaScript,
            color: false,
            sort_keys: false,
        }
        .write(
            &graph,
            0,
            &mut json_format::LimitedText {
                text: &mut output,
                remaining: &mut remaining,
            },
        )
        .map_err(|_| limit("maxOutputBytes", budget.limits.max_output_bytes))?;
        output.push('\n');
    }
    budget.check_cancelled()?;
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

fn attribute_type(value: &str) -> u8 {
    if value.is_empty() {
        0
    } else if let Ok(n) = value.parse::<i64>() {
        if n.unsigned_abs() <= 9_007_199_254_740_991 {
            1
        } else {
            3
        }
    } else if value.parse::<f64>().is_ok() {
        2
    } else {
        3
    }
}
