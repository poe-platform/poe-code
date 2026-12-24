use super::{csvkit_records, format_csv_row, read_csv_input};
use crate::commands::{operand_stat, write_operand};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::{
    fuse::{FuseCreateFlag, FuseFileSystem},
    resolve_posix_path,
};
use crate::{ExecutionBudget, ShellLimits};

pub(super) fn run(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<BuiltinOutcome, String> {
    let mut operands = Vec::new();
    let mut output = None;
    let mut delimiter = None;
    let mut no_headers = false;
    let mut positional = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if positional || arg == "-" || !arg.starts_with('-') {
            operands.push(arg.clone());
            continue;
        }
        if arg == "--" {
            positional = true;
            continue;
        }
        if matches!(arg.as_str(), "--help" | "-h") {
            return Ok(super::ok_out(
                "Usage: xan sample [options] <sample-size> [<input>]\nUniform reservoir sampling; sample-size must be positive.\nOptions: -n/--no-headers, -d/--delimiter BYTE, -o/--output PATH\nSeeded, weighted and grouped sampling are unsupported in this bounded profile.\n",
            ));
        }
        if matches!(arg.as_str(), "--no-headers" | "-n") && !no_headers {
            no_headers = true;
            continue;
        }
        let (name, attached) = if let Some(long) = arg.strip_prefix("--") {
            long.split_once('=')
                .map_or((long, None), |(name, value)| (name, Some(value)))
        } else if let Some(value) = arg.strip_prefix("-o") {
            ("output", (!value.is_empty()).then_some(value))
        } else if let Some(value) = arg.strip_prefix("-d") {
            ("delimiter", (!value.is_empty()).then_some(value))
        } else {
            return Err(format!("unknown or repeated option {arg}"));
        };
        if !matches!(name, "output" | "delimiter") {
            return Err(format!("unsupported option --{name}"));
        }
        let value = attached
            .or_else(|| args.next().map(String::as_str))
            .ok_or_else(|| format!("missing value for --{name}"))?;
        match name {
            "output" if output.is_none() => output = Some(value),
            "delimiter" if delimiter.is_none() => {
                let value = if value == "\\t" { "\t" } else { value };
                if value.len() != 1
                    || !value.is_ascii()
                    || matches!(value.as_bytes()[0], 0 | b'\n' | b'\r' | b'"')
                {
                    return Err(
                        "delimiter must be one ASCII byte other than NUL, newline or quote".into(),
                    );
                }
                delimiter = Some(value.as_bytes()[0]);
            }
            _ => return Err(format!("repeated option --{name}")),
        }
    }
    let Some(size) = operands
        .first()
        .and_then(|s| s.parse::<std::num::NonZeroUsize>().ok())
    else {
        return Err("sample size must be a positive integer".into());
    };
    let files = &operands[1..];
    if files.len() > 1 {
        return Err("too many input files".into());
    }
    if let Some(file) = files.first().filter(|s| *s != "-") {
        let path = resolve_posix_path(cwd, file);
        if operand_stat(fs, budget, &path, true)?.metadata.kind
            == crate::vfs::VfsEntryKind::Directory
        {
            return Err(format!("{file}: is a directory"));
        }
    }
    let delimiter =
        delimiter.unwrap_or_else(|| match files.first().and_then(|s| s.rsplit('.').next()) {
            Some("tsv" | "tab") => b'\t',
            Some("psv") => b'|',
            Some("ssv") => b';',
            _ => b',',
        });
    budget.check_cancelled()?;
    let text = read_csv_input(files, stdin, cwd, fs, budget)?;
    if text.len() > budget.limits.max_input_bytes {
        return Err(budget.record_exceeded(ShellLimits::limit_error(
            "maxInputBytes",
            budget.limits.max_input_bytes,
        )));
    }
    let memory = budget.alloc_guard.scope();
    memory.reserve(text.capacity())?;
    let mut reservoir: Vec<&str> = Vec::new();
    let mut header = None;
    let mut width: Option<usize> = None;
    let mut count = 0usize;
    let mut offset = 0usize;
    let bytes = text.as_bytes();
    // Scan borrowed records, retaining only sample references. Quoted newlines
    // and doubled quotes stay in the record for the shared CSV decoder.
    while offset < bytes.len() {
        budget.tick_loop()?;
        let start = offset;
        let mut quoted = false;
        let mut field_start = true;
        let mut fields = 1usize;
        while offset < bytes.len() {
            if offset.is_multiple_of(4096) {
                budget.check_cancelled()?;
            }
            let byte = bytes[offset];
            if quoted {
                if byte == b'"' {
                    if bytes.get(offset + 1) == Some(&b'"') {
                        offset += 1;
                    } else {
                        quoted = false;
                    }
                }
            } else if byte == b'\n' || byte == b'\r' {
                break;
            } else if field_start && byte == b'"' {
                quoted = true;
                field_start = false;
            } else if byte == delimiter {
                fields += 1;
                field_start = true;
            } else {
                field_start = false;
            }
            offset += 1;
        }
        let record = &text[start..offset];
        if offset < bytes.len() {
            let cr = bytes[offset] == b'\r';
            offset += 1;
            if cr && bytes.get(offset) == Some(&b'\n') {
                offset += 1;
            }
        }
        if record.is_empty() {
            continue;
        }
        if width.is_some_and(|width| width != fields) {
            return Err(format!(
                "found record with {fields} fields, expected {}",
                width.unwrap()
            ));
        }
        width = Some(fields);
        if !no_headers && header.is_none() {
            header = Some(record);
            continue;
        }
        count += 1;
        if reservoir.len() < size.get() {
            if reservoir.len() == reservoir.capacity() {
                let grow = reservoir
                    .capacity()
                    .max(1)
                    .min(size.get() - reservoir.len());
                memory.reserve(
                    grow.checked_mul(size_of::<&str>())
                        .ok_or("sample size is too large")?,
                )?;
                reservoir.reserve_exact(grow);
            }
            reservoir.push(record);
        } else {
            // Reject the incomplete remainder to avoid modulo bias.
            let range = count as u64;
            let threshold = range.wrapping_neg() % range;
            let chosen = loop {
                budget.tick_loop()?;
                let mut bytes = [0; 8];
                crate::vfs::memory::fill_random(&mut bytes)?;
                let value = u64::from_le_bytes(bytes);
                if value >= threshold {
                    break (value % range) as usize;
                }
            };
            if chosen < reservoir.len() {
                reservoir[chosen] = record;
            }
        }
    }
    let output_delimiter = match output.and_then(|s| s.rsplit('.').next()) {
        Some("tsv" | "tab") => '\t',
        Some("psv") => '|',
        Some("ssv") => ';',
        _ => ',',
    };
    let mut out = String::new();
    for record in header.into_iter().chain(reservoir) {
        budget.check_cancelled()?;
        // Bound decoder and formatter temporaries, including worst-case empty
        // fields, before allocating them. Only sampled rows are decoded.
        let temporary = record
            .len()
            .saturating_mul(8)
            .saturating_add(width.unwrap_or(0).saturating_mul(8 * size_of::<String>()));
        let _row_memory = memory.reserve_temporary(temporary)?;
        let row = csvkit_records::records(record, delimiter as char, '"', false, 0)
            .next()
            .ok_or("missing CSV record")??;
        let encoded = if row.len() == 1 && row[0].is_empty() {
            "\"\"\n".to_string()
        } else {
            format_csv_row(&row, output_delimiter)
        };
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
    }
    if let Some(file) = output.filter(|s| *s != "-") {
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
