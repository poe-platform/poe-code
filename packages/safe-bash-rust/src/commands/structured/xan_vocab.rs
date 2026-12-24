use super::{
    csvkit_records, format_csv_row, read_csv_input, resolve_xan_col_endpoint,
    resolve_xan_select_indices,
};
use crate::commands::{operand_stat, write_operand};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::{
    VfsEntryKind,
    fuse::{FuseCreateFlag, FuseFileSystem},
    resolve_posix_path,
};
use crate::{ExecutionBudget, ShellLimits};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Default)]
struct Document {
    keys: Vec<String>,
    count: usize,
    tokens: HashSet<usize>,
}

struct Token {
    text: String,
    count: usize,
    docs: usize,
}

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
                    'd' => "delimiter",
                    'o' => "output",
                    'T' => "token",
                    'D' => "doc",
                    _ => return Err(format!("unknown option -{letter}")),
                };
                if !matches!(name, "help" | "no-headers") {
                    let suffix = &arg[offset + 2..];
                    flags.push((name, (!suffix.is_empty()).then_some(suffix)));
                    break;
                }
                flags.push((name, None));
            }
        }
        for (name, inline) in flags {
            let value = match name {
                "help" | "no-headers" | "implode" => {
                    if inline.is_some() {
                        return Err(format!("option --{name} takes no value"));
                    }
                    "true"
                }
                "delimiter" | "output" | "token" | "doc" | "sep" => inline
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
        return Ok(super::ok_out(
            "Usage: xan vocab corpus|doc|token [options] [<input>]\nCompute vocabulary statistics from tokenized CSV documents.\nOptions: -T/--token COLUMN, -D/--doc COLUMNS, --sep TEXT (default: space),\n         --implode (one token per row; requires --doc), -n/--no-headers,\n         -d/--delimiter BYTE, -o/--output PATH\nThe bounded native profile supports corpus, doc and token statistics; doc-token and cooc are unsupported.\n",
        ));
    }
    if operands.is_empty()
        || operands.len() > 2
        || !matches!(operands[0].as_str(), "corpus" | "doc" | "token")
    {
        return Err("expected corpus, doc or token and at most one input file".into());
    }
    let implode = options.contains_key("implode");
    if implode && !options.contains_key("doc") {
        return Err("--implode requires --doc".into());
    }
    let separator = options.get("sep").copied().unwrap_or(" ");
    if separator.is_empty() {
        return Err("separator must not be empty".into());
    }
    let files = &operands[1..];
    let delimiter = match options.get("delimiter").copied() {
        Some("\\t") => '\t',
        Some(value)
            if value.len() == 1
                && value.is_ascii()
                && !matches!(value.as_bytes()[0], 0 | b'\n' | b'\r' | b'"') =>
        {
            value.as_bytes()[0] as char
        }
        Some(_) => {
            return Err(
                "delimiter must be a single ASCII byte other than NUL, newline or quote".into(),
            );
        }
        None => match files.first().and_then(|s| s.rsplit('.').next()) {
            Some("tsv" | "tab") => '\t',
            Some("psv") => '|',
            Some("ssv") => ';',
            _ => ',',
        },
    };
    if let Some(file) = files.first().filter(|s| *s != "-")
        && operand_stat(fs, budget, &resolve_posix_path(cwd, file), true)?
            .metadata
            .kind
            == VfsEntryKind::Directory
    {
        return Err(format!("{file}: is a directory"));
    }
    budget.check_cancelled()?;
    let text = read_csv_input(files, stdin, cwd, fs, budget)?;
    if text.len() > budget.limits.max_input_bytes {
        return Err(budget.record_exceeded(ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let memory = budget.alloc_guard.scope();
    // Bound the input, current decoded row, header, selections and key scratch
    // before CSV decoding. Documents and token memberships are admitted below.
    let fields = text
        .bytes()
        .filter(|&b| b == delimiter as u8)
        .count()
        .saturating_add(1);
    memory.reserve(
        text.capacity()
            .saturating_mul(8)
            .saturating_add(fields.saturating_mul(256))
            .saturating_add(512),
    )?;
    let mut records = csvkit_records::records(&text, delimiter, '"', false, 0)
        .filter(|row| !matches!(row, Ok(cells) if cells.is_empty()));
    let first = records.next().transpose()?.ok_or("missing token column")?;
    let no_headers = options.contains_key("no-headers");
    let names = if no_headers {
        (0..first.len()).map(|i| i.to_string()).collect()
    } else {
        first.clone()
    };
    let selected = selection(
        options
            .get("token")
            .copied()
            .unwrap_or(if implode { "token" } else { "tokens" }),
        &names,
    )?;
    if selected.len() != 1 {
        return Err("expected one token column".into());
    }
    let column = selected[0];
    let doc_columns = options
        .get("doc")
        .map(|spec| selection(spec, &names))
        .transpose()?
        .unwrap_or_default();
    let doc_headers: Vec<String> = if doc_columns.is_empty() {
        vec!["doc".into()]
    } else {
        doc_columns.iter().map(|&i| first[i].clone()).collect()
    };
    let mut document_ids = HashMap::<Vec<String>, usize>::new();
    let mut documents = Vec::<Document>::new();
    let mut token_ids = HashMap::<String, usize>::new();
    let mut tokens = Vec::<Token>::new();
    let mut total = 0usize;
    for (index, row) in no_headers
        .then_some(Ok(first))
        .into_iter()
        .chain(records)
        .enumerate()
    {
        budget.tick_loop()?;
        let row = row?;
        if row.len() != names.len() {
            return Err(format!(
                "found record with {} fields, expected {}",
                row.len(),
                names.len()
            ));
        }
        let keys: Vec<String> = if doc_columns.is_empty() {
            vec![index.to_string()]
        } else {
            doc_columns.iter().map(|&i| row[i].clone()).collect()
        };
        let text = &row[column];
        // splitn(1) keeps an imploded cell intact without allocating a token list.
        for token in text.splitn(if implode { 1 } else { usize::MAX }, separator) {
            budget.tick_loop()?;
            let token = token.trim();
            if token.is_empty() {
                continue;
            }
            let doc_id = if let Some(&id) = document_ids.get(&keys) {
                id
            } else {
                memory.reserve(keys.iter().fold(512usize, |n, key| {
                    n.saturating_add(key.len().saturating_mul(2))
                        .saturating_add(128)
                }))?;
                let id = documents.len();
                document_ids.insert(keys.clone(), id);
                documents.push(Document {
                    keys: keys.clone(),
                    ..Default::default()
                });
                id
            };
            let token_id = if let Some(&id) = token_ids.get(token) {
                id
            } else {
                memory.reserve(token.len().saturating_mul(2).saturating_add(256))?;
                let id = tokens.len();
                token_ids.insert(token.into(), id);
                tokens.push(Token {
                    text: token.into(),
                    count: 0,
                    docs: 0,
                });
                id
            };
            let doc = &mut documents[doc_id];
            if !doc.tokens.contains(&token_id) {
                memory.reserve(128)?;
                doc.tokens.insert(token_id);
                tokens[token_id].docs += 1;
            }
            doc.count += 1;
            tokens[token_id].count += 1;
            total += 1;
        }
    }
    let output = options.get("output").copied().filter(|s| *s != "-");
    let delimiter = match output.and_then(|s| s.rsplit('.').next()) {
        Some("tsv" | "tab") => '\t',
        Some("psv") => '|',
        Some("ssv") => ';',
        _ => ',',
    };
    let mut out = String::new();
    let mut emit = |row: &[String]| -> Result<(), String> {
        budget.tick_loop()?;
        let temporary = row.iter().fold(256usize, |n, cell| {
            n.saturating_add(cell.len().saturating_mul(4))
                .saturating_add(128)
        });
        let _temporary = memory.reserve_temporary(temporary)?;
        let encoded = format_csv_row(row, delimiter);
        let len = out
            .len()
            .checked_add(encoded.len())
            .ok_or("output size overflow")?;
        if len > budget.remaining_output_bytes() {
            return Err(budget.record_exceeded(ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        if len > out.capacity() {
            let capacity = len
                .max(out.capacity().saturating_mul(2))
                .min(budget.remaining_output_bytes());
            memory.reserve(capacity - out.capacity())?;
            out.reserve_exact(capacity - out.len());
        }
        out.push_str(&encoded);
        Ok(())
    };
    let count = documents.len() as f64;
    match operands[0].as_str() {
        "corpus" => {
            emit(&[
                "doc_count".into(),
                "token_count".into(),
                "distinct_token_count".into(),
                "average_doc_len".into(),
            ])?;
            emit(&[
                documents.len().to_string(),
                total.to_string(),
                tokens.len().to_string(),
                (total as f64 / count).to_string(),
            ])?;
        }
        "doc" => {
            let mut header = doc_headers;
            header.extend(["token_count".into(), "distinct_token_count".into()]);
            emit(&header)?;
            for doc in documents {
                let mut row = doc.keys;
                row.extend([doc.count.to_string(), doc.tokens.len().to_string()]);
                emit(&row)?;
            }
        }
        "token" => {
            emit(&[
                "token".into(),
                "gf".into(),
                "df".into(),
                "df_ratio".into(),
                "idf".into(),
                "gfidf".into(),
                "pigeon".into(),
            ])?;
            for token in tokens {
                let gf = token.count as f64;
                let df = token.docs as f64;
                emit(&[
                    token.text,
                    token.count.to_string(),
                    token.docs.to_string(),
                    (df / count).to_string(),
                    (count / df).ln().to_string(),
                    (gf * (count / df)).to_string(),
                    ((count - count * ((count - 1.0) / count).powf(gf)) / df).to_string(),
                ])?;
            }
        }
        _ => unreachable!(),
    }
    budget.check_cancelled()?;
    if let Some(file) = output {
        write_operand(
            fs,
            budget,
            &resolve_posix_path(cwd, file),
            out.as_bytes(),
            FuseCreateFlag::Write,
        )
        .map_err(|e| format!("cannot write output file '{file}': {e}"))?;
        out.clear();
    }
    Ok(BuiltinOutcome {
        stdout: out,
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
