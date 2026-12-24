use super::*;
use paltoquet::tokenizers::{WordTokenizerBuilder, split_paragraphs, split_sentences};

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
                    Some(b'c') => "column",
                    Some(b'L') => "lower",
                    Some(b'u') => "uniq",
                    Some(b'S') => "simple",
                    Some(b'A') => "aerated",
                    _ => return Err("unsupported option in bounded CSV profile".into()),
                };
                (name, (arg.len() > 2).then(|| &arg[2..]))
            };
            let value = match name {
                "help" | "no-headers" | "keep-text" | "lower" | "uniq" | "simple" | "aerated"
                | "squeeze"
                    if attached.is_none() =>
                {
                    ""
                }
                "output" | "delimiter" | "column" | "sep" => attached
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
                "Usage: xan tokenize words|sentences|paragraphs COLUMN [INPUT]\n\
Split a CSV text column, appending tokens, sentence, or paragraph.\n\
Options: -c/--column NAME, --keep-text, -n/--no-headers,\n\
         -d/--delimiter BYTE, -o/--output PATH, -h/--help.\n\
Words: --sep TEXT (default: space), -L/--lower, -u/--uniq, -S/--simple.\n\
Paragraphs: -A/--aerated. Sentences: --squeeze.\n\
Other upstream options are unsupported in this bounded profile.\n",
            ));
        }
        if !(2..=3).contains(&operands.len())
            || !matches!(operands[0].as_str(), "words" | "sentences" | "paragraphs")
        {
            return Err("expected words|sentences|paragraphs COLUMN [INPUT]".into());
        }
        let mode = operands[0].as_str();
        let delimiter = match options.get("delimiter").copied() {
            Some("\\t") => '\t',
            Some(value)
                if value.len() == 1
                    && value.is_ascii()
                    && !matches!(value.as_bytes()[0], 0 | 10 | 13 | 34) =>
            {
                value.chars().next().unwrap()
            }
            Some(_) => return Err("unsupported delimiter".into()),
            None => file_delimiter(operands.get(2).map(String::as_str)),
        };
        if (operands.len() == 2 || operands[2] == "-")
            && stdin.len() > budget.limits.max_input_bytes
        {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
        }
        let text = read_csv_input(&operands[2..], stdin, cwd, fs, budget)?;
        if text.len() > budget.limits.max_input_bytes {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxInputBytes",
                budget.limits.max_input_bytes,
            )));
        }
        // Admit CSV cells and row references before parsing. Token storage is
        // admitted separately per row and released before processing the next.
        memory.reserve(text.len().saturating_mul(128))?;
        budget.check_cancelled()?;
        let rows = parse_csv_rows(&text, delimiter);
        let no_headers = options.contains_key("no-headers");
        let headers = if no_headers {
            rows.first()
                .map(|row| vec![String::new(); row.len()])
                .unwrap_or_default()
        } else {
            rows.first().cloned().unwrap_or_default()
        };
        let column = resolve_xan_col_endpoint(&operands[1], &headers)
            .ok_or("expected one existing column name or index")?;
        let output_path = options.get("output").copied();
        let output_delimiter = file_delimiter(output_path);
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
        let mut emit = |row: &[String], token: &str| -> Result<(), String> {
            budget.tick_iteration()?;
            let cells = row
                .iter()
                .enumerate()
                .filter(|(index, _)| options.contains_key("keep-text") || *index != column)
                .map(|(_, cell)| cell.as_str())
                .chain(std::iter::once(token));
            let width = row.len() + usize::from(options.contains_key("keep-text"));
            for (index, cell) in cells.enumerate() {
                budget.tick_iteration()?;
                if index > 0 {
                    append(output_delimiter.encode_utf8(&mut [0; 4]))?;
                }
                if cell.contains([output_delimiter, '"', '\n', '\r'])
                    || (width == 1 && cell.is_empty())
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
        };
        if !no_headers {
            emit(
                &headers,
                options.get("column").copied().unwrap_or(match mode {
                    "words" => "tokens",
                    "sentences" => "sentence",
                    _ => "paragraph",
                }),
            )?;
        }
        let tokenizer = WordTokenizerBuilder::new().build();
        for row in rows.iter().skip(usize::from(!no_headers)) {
            budget.tick_iteration()?;
            if row.len() != headers.len() {
                return Err("inconsistent field count".into());
            }
            let text = &row[column];
            // Charge scans even for one long token or whitespace-only cells.
            for _ in text.chars() {
                budget.tick_iteration()?;
            }
            let token_memory = budget.alloc_guard.scope();
            token_memory.reserve(text.len().saturating_mul(128).saturating_add(64))?;
            match mode {
                "paragraphs" => {
                    for token in split_paragraphs(text, options.contains_key("aerated")) {
                        emit(row, token)?;
                    }
                }
                "sentences" => {
                    let squeezed;
                    let text = if options.contains_key("squeeze") {
                        squeezed = text.split_whitespace().collect::<Vec<_>>().join(" ");
                        &squeezed
                    } else {
                        text
                    };
                    for token in split_sentences(text) {
                        emit(row, token)?;
                    }
                }
                _ => {
                    let tokens: Box<dyn Iterator<Item = _>> = if options.contains_key("simple") {
                        Box::new(tokenizer.simple_tokenize(text))
                    } else {
                        Box::new(tokenizer.tokenize(text))
                    };
                    let mut words = Vec::new();
                    for token in tokens {
                        budget.tick_iteration()?;
                        let (text, _) = token.to_pair();
                        words.push(if options.contains_key("lower") {
                            text.to_lowercase()
                        } else {
                            text
                        });
                    }
                    if options.contains_key("uniq") {
                        words.sort_unstable();
                        words.dedup();
                    }
                    let separator = options.get("sep").copied().unwrap_or(" ");
                    let length = words
                        .iter()
                        .fold(0usize, |size, word| size.saturating_add(word.len()))
                        .saturating_add(
                            words
                                .len()
                                .saturating_sub(1)
                                .saturating_mul(separator.len()),
                        );
                    if length > budget.remaining_output_bytes() {
                        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                            "maxOutputBytes",
                            budget.limits.max_output_bytes,
                        )));
                    }
                    token_memory.reserve(length)?;
                    emit(row, &words.join(separator))?;
                }
            }
        }
        budget.check_cancelled()?;
        if let Some(path) = output_path.filter(|path| *path != "-") {
            write_operand(
                fs,
                budget,
                &resolve_posix_path(cwd, path),
                output.as_bytes(),
                FuseCreateFlag::Write,
            )?;
            Ok(ok_out(""))
        } else {
            Ok(BuiltinOutcome {
                stdout: output,
                stderr: String::new(),
                exit_code: 0,
            })
        }
    })();
    result.unwrap_or_else(|error| err_out(&format!("xan tokenize: {error}\n"), 1))
}

fn file_delimiter(path: Option<&str>) -> char {
    match path {
        Some(path) if path.ends_with(".tsv") => '\t',
        Some(path) if path.ends_with(".psv") => '|',
        Some(path) if path.ends_with(".ssv") => ';',
        _ => ',',
    }
}
