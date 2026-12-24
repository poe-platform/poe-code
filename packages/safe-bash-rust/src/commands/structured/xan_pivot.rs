use super::*;
use std::collections::HashMap;

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let result = (|| -> Result<BuiltinOutcome, String> {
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
                    Some(b'g') => "groupby",
                    _ => return Err("unsupported option in bounded CSV profile".into()),
                };
                (name, (arg.len() > 2).then(|| &arg[2..]))
            };
            let value = match name {
                "help" | "no-headers" if attached.is_none() => "",
                "output" | "delimiter" | "groupby" | "column-sep" => attached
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
                "Usage: xan pivot [options] [COLUMNS EXPRESSION] [INPUT]\nAlias: pivot-wider\nDefaults: name, first(value).\nAggregates: first, last, count, sum, mean, min, max (one column argument).\nOptions: -g/--groupby COLUMNS, --column-sep TEXT, -n/--no-headers,\n         -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n",
            ));
        }
        if operands.len() > 3 {
            return Err("expected [COLUMNS EXPRESSION] [INPUT]".into());
        }
        let (selection, expression, files) = if operands.len() >= 2 {
            (operands[0].as_str(), operands[1].as_str(), &operands[2..])
        } else {
            ("name", "first(value)", &operands[..])
        };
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
        if (files.is_empty() || files[0] == "-") && stdin.len() > budget.limits.max_input_bytes {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
        }
        let text = read_csv_input(files, stdin, cwd, fs, budget)?;
        // Admit CSV cells, sparse group maps, row references and joined pivot names.
        // Empty fields still have allocation overhead; their separators count here.
        memory.reserve(text.len().saturating_mul(256))?;
        budget.tick_iteration()?;
        let rows = parse_csv_rows(&text, detect_xan_delim(&text, delimiter));
        let no_headers = options.contains_key("no-headers");
        let headers = if no_headers {
            rows.first()
                .map(|row| vec![String::new(); row.len()])
                .unwrap_or_default()
        } else {
            rows.first().cloned().unwrap_or_default()
        };
        let select = |spec: &str| -> Result<Vec<usize>, String> {
            let mut indices = Vec::new();
            for part in spec.split(',') {
                budget.tick_iteration()?;
                if let Some((start, end)) = part.split_once(':') {
                    for endpoint in [start, end] {
                        if !endpoint.trim().is_empty()
                            && resolve_xan_col_endpoint(endpoint, &headers).is_none()
                        {
                            return Err(format!("unknown selected column: {endpoint}"));
                        }
                    }
                }
                let resolved = resolve_xan_select_indices(part, &headers);
                if resolved.is_empty() || resolved.iter().any(|&index| index >= headers.len()) {
                    return Err(format!("unknown selected column: {part}"));
                }
                indices.extend(resolved);
            }
            Ok(indices)
        };
        let pivot = select(selection)?;
        let projections = parse_xan_projections(expression);
        if projections.len() != 1 {
            return Err("expected a single aggregation clause".into());
        }
        let expression = projections[0].0.trim();
        let (function, argument) = expression
            .split_once('(')
            .and_then(|(function, rest)| {
                rest.strip_suffix(')')
                    .map(|arg| (function.trim(), arg.trim()))
            })
            .ok_or("expected an aggregate call")?;
        let function = function.to_ascii_lowercase();
        if !matches!(
            function.as_str(),
            "first" | "last" | "count" | "sum" | "mean" | "min" | "max"
        ) {
            return Err("unsupported aggregate in bounded CSV profile".into());
        }
        let field = if argument.is_empty() && function == "count" {
            None
        } else {
            let column = if let Some(index) = argument
                .strip_prefix("col(")
                .and_then(|rest| rest.strip_suffix(')'))
            {
                index
                    .trim()
                    .parse::<usize>()
                    .ok()
                    .filter(|&index| index < headers.len())
            } else {
                headers.iter().position(|header| header == argument)
            };
            Some(column.ok_or("unknown aggregate column")?)
        };
        if field.is_some_and(|field| pivot.contains(&field)) {
            return Err("aggregation cannot work on the pivot column!".into());
        }
        let grouping = if let Some(groupby) = options.get("groupby") {
            let grouping = select(groupby)?;
            if grouping
                .iter()
                .any(|index| pivot.contains(index) || field == Some(*index))
            {
                return Err("-g/--groupby cannot contain columns used to pivot or used in aggregation clause!".into());
            }
            grouping
        } else {
            (0..headers.len())
                .filter(|index| !pivot.contains(index) && field != Some(*index))
                .collect()
        };
        let separator = options.get("column-sep").copied().unwrap_or("_");
        let mut column_indices = HashMap::new();
        let mut columns = Vec::new();
        let mut group_indices = HashMap::new();
        let mut groups = Vec::new();
        let mut cells: HashMap<(usize, usize), Vec<&[String]>> = HashMap::new();
        for row in rows.iter().skip(usize::from(!no_headers)) {
            budget.tick_iteration()?;
            if row.len() != headers.len() {
                return Err("inconsistent field count".into());
            }
            // Repeated selections and separators can expand beyond the input size.
            let mut key_bytes = grouping.len().saturating_mul(32);
            for &index in &pivot {
                budget.tick_iteration()?;
                key_bytes = key_bytes
                    .saturating_add(
                        row[index]
                            .len()
                            .saturating_add(separator.len())
                            .saturating_mul(8),
                    )
                    .saturating_add(32);
            }
            for &index in &grouping {
                budget.tick_iteration()?;
                key_bytes = key_bytes.saturating_add(row[index].len().saturating_mul(8));
            }
            memory.reserve(key_bytes)?;
            let column = pivot
                .iter()
                .map(|&index| row[index].as_str())
                .collect::<Vec<_>>()
                .join(separator);
            let next_column = columns.len();
            let column_index = *column_indices.entry(column.clone()).or_insert_with(|| {
                columns.push(column);
                next_column
            });
            let key: Vec<&str> = grouping.iter().map(|&index| row[index].as_str()).collect();
            let next_group = groups.len();
            let group_index = *group_indices.entry(key.clone()).or_insert_with(|| {
                groups.push(key);
                next_group
            });
            cells
                .entry((group_index, column_index))
                .or_default()
                .push(row);
        }
        let delimiter = match options.get("output").copied() {
            Some(path) if path.ends_with(".tsv") => '\t',
            Some(path) if path.ends_with(".psv") => '|',
            Some(path) if path.ends_with(".ssv") => ';',
            _ => ',',
        };
        let mut output = String::new();
        let width = grouping.len().saturating_add(columns.len());
        let _row_memory = memory.reserve_temporary(
            width
                .saturating_mul(128)
                .saturating_add(text.len().saturating_mul(4)),
        )?;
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
        if !no_headers {
            let mut header: Vec<String> = grouping
                .iter()
                .map(|&index| headers[index].clone())
                .collect();
            header.extend(columns.iter().cloned());
            append(&header)?;
        }
        for (group_index, group) in groups.iter().enumerate() {
            let mut row: Vec<String> = group.iter().map(|value| (*value).to_owned()).collect();
            for column_index in 0..columns.len() {
                budget.tick_iteration()?;
                let Some(records) = cells.get(&(group_index, column_index)) else {
                    row.push(String::new());
                    continue;
                };
                let mut count = 0usize;
                let mut first = None;
                let mut last = None;
                let mut integer_sum = 0i128;
                let mut float_sum = None;
                let mut extent: Option<(csvkit_decimal::Decimal, &str)> = None;
                for record in records {
                    budget.tick_iteration()?;
                    let value = field.map(|index| record[index].as_str());
                    if value == Some("") {
                        continue;
                    }
                    count += 1;
                    if matches!(function.as_str(), "first" | "last") {
                        first = first.or(value);
                        last = value;
                    } else if function != "count" {
                        let value = value.ok_or("expected an aggregate column")?;
                        let number = value
                            .parse::<f64>()
                            .map_err(|_| "aggregate requires numeric values")?;
                        if !number.is_finite() {
                            return Err("non-finite aggregate value".into());
                        }
                        if matches!(function.as_str(), "min" | "max") {
                            let decimal = csvkit_decimal::Decimal::parse(value, false)
                                .ok_or("aggregate requires numeric values")?;
                            if extent.as_ref().is_none_or(|(current, _)| {
                                let ordering = decimal.cmp(current);
                                if function == "min" {
                                    ordering.is_lt()
                                } else {
                                    ordering.is_gt()
                                }
                            }) {
                                extent = Some((decimal, value));
                            }
                        }
                        if matches!(function.as_str(), "sum" | "mean") {
                            if let Ok(integer) = value.parse::<i64>() {
                                if let Some(sum) = &mut float_sum {
                                    *sum += integer as f64;
                                } else {
                                    integer_sum += i128::from(integer);
                                }
                            } else {
                                *float_sum.get_or_insert(integer_sum as f64) += number;
                            }
                            if float_sum.is_some_and(|sum| !sum.is_finite()) {
                                return Err("non-finite aggregate result".into());
                            }
                        }
                    }
                }
                row.push(match function.as_str() {
                    "first" => first.unwrap_or("").to_owned(),
                    "last" => last.unwrap_or("").to_owned(),
                    "count" => count.to_string(),
                    "sum" => {
                        float_sum.map_or_else(|| integer_sum.to_string(), |sum| sum.to_string())
                    }
                    _ if count == 0 => String::new(),
                    "mean" => (float_sum.unwrap_or(integer_sum as f64) / count as f64).to_string(),
                    "min" | "max" => {
                        let value = extent.expect("nonempty numeric aggregate").1;
                        value.parse::<i64>().map_or_else(
                            |_| value.parse::<f64>().expect("validated number").to_string(),
                            |integer| integer.to_string(),
                        )
                    }
                    _ => unreachable!(),
                });
            }
            append(&row)?;
        }
        if let Some(path) = options.get("output").filter(|path| **path != "-") {
            let full = resolve_posix_path(cwd, path);
            write_operand(fs, budget, &full, output.as_bytes(), FuseCreateFlag::Write)
                .map_err(|error| format!("cannot write output file '{path}': {error}"))?;
            Ok(ok_out(""))
        } else {
            Ok(ok_out(&output))
        }
    })();
    result.unwrap_or_else(|error| err_out(&format!("xan pivot: {}\n", error.trim_end()), 1))
}
