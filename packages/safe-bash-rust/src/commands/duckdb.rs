use super::{CommandInput, CommandWriter};
use crate::budget::alloc::AllocationScope;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::{ExecutionBudget, ShellLimits};
use std::collections::BTreeMap;

const SQL_PROFILE: &str = "unsupported SQL; expected SELECT key, SUM(value) AS total FROM read_csv('path') GROUP BY key ORDER BY key";

fn memory_error(budget: &ExecutionBudget) -> String {
    budget.record_exceeded(ShellLimits::limit_error(
        "maxMemoryBytes",
        budget.limits.max_memory_bytes,
    ))
}

fn grow<T>(
    values: &mut Vec<T>,
    required: usize,
    memory: &AllocationScope,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    if required <= values.capacity() {
        return Ok(());
    }
    let capacity = required.max(values.capacity().saturating_mul(2)).max(8);
    memory
        .reserve((capacity - values.capacity()).saturating_mul(size_of::<T>()))
        .map_err(|_| memory_error(budget))?;
    // Reallocation can keep the old buffer alive until its contents are moved.
    let _old = memory
        .reserve_temporary(values.capacity().saturating_mul(size_of::<T>()))
        .map_err(|_| memory_error(budget))?;
    values
        .try_reserve_exact(capacity - values.len())
        .map_err(|_| "cannot allocate CSV buffer".to_owned())
}

// A deliberately non-recursive parser: never execute SQL outside this profile.
struct Sql<'a> {
    rest: &'a str,
    budget: &'a ExecutionBudget,
}

impl Sql<'_> {
    fn word(&mut self) -> Result<&str, String> {
        self.rest = self.rest.trim_start();
        let end = self
            .rest
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .unwrap_or(self.rest.len());
        let (word, rest) = self.rest.split_at(end);
        if word.is_empty() || word.starts_with(|c: char| c.is_ascii_digit()) {
            return Err(SQL_PROFILE.into());
        }
        self.budget.tick_iteration()?;
        self.rest = rest;
        Ok(word)
    }

    fn keyword(&mut self, expected: &str) -> Result<(), String> {
        if self.word()?.eq_ignore_ascii_case(expected) {
            Ok(())
        } else {
            Err(SQL_PROFILE.into())
        }
    }

    fn punctuation(&mut self, expected: char) -> Result<(), String> {
        self.rest = self
            .rest
            .trim_start()
            .strip_prefix(expected)
            .ok_or(SQL_PROFILE)?;
        self.budget.tick_iteration()
    }

    fn quoted(&mut self, quote: char) -> Result<String, String> {
        self.punctuation(quote)?;
        let mut value = String::new();
        loop {
            self.budget.tick_iteration()?;
            let c = self.rest.chars().next().ok_or(SQL_PROFILE)?;
            self.rest = &self.rest[c.len_utf8()..];
            if c == quote {
                if let Some(rest) = self.rest.strip_prefix(quote) {
                    self.rest = rest;
                } else {
                    return Ok(value);
                }
            }
            value.push(c);
        }
    }

    fn identifier(&mut self) -> Result<String, String> {
        if self.rest.trim_start().starts_with('"') {
            self.quoted('"')
        } else {
            self.word().map(str::to_owned)
        }
    }
}

// Read one record at a time, preserving embedded newlines and rejecting broken
// quoting instead of silently producing an aggregate from malformed input.
fn record(
    chars: &mut std::iter::Peekable<std::str::Chars<'_>>,
    memory: &AllocationScope,
    budget: &ExecutionBudget,
) -> Result<Option<Vec<String>>, String> {
    if chars.peek().is_none() {
        return Ok(None);
    }
    let mut row = Vec::new();
    loop {
        let mut field = Vec::new();
        if chars.next_if_eq(&'"').is_some() {
            loop {
                budget.tick_iteration()?;
                let c = chars
                    .next()
                    .ok_or("invalid CSV: unterminated quoted field")?;
                if c == '"' && chars.next_if_eq(&'"').is_none() {
                    break;
                }
                let required = field.len().saturating_add(c.len_utf8());
                grow(&mut field, required, memory, budget)?;
                field.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
            }
        } else {
            while let Some(&c) = chars.peek() {
                budget.tick_iteration()?;
                if matches!(c, ',' | '\r' | '\n') {
                    break;
                }
                if c == '"' {
                    return Err("invalid CSV: quote in unquoted field".into());
                }
                let required = field.len().saturating_add(c.len_utf8());
                grow(&mut field, required, memory, budget)?;
                field.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                chars.next();
            }
        }
        let required = row.len().saturating_add(1);
        grow(&mut row, required, memory, budget)?;
        row.push(String::from_utf8(field).expect("CSV characters are UTF-8"));
        match chars.next() {
            Some(',') => {}
            Some('\r') => {
                chars.next_if_eq(&'\n');
                return Ok(Some(row));
            }
            Some('\n') | None => return Ok(Some(row)),
            _ => return Err("invalid CSV: text after closing quote".into()),
        }
    }
}

fn csv_field(value: &str, output: &mut Vec<u8>) {
    if value.contains([',', '"', '\n', '\r']) {
        output.push(b'"');
        for c in value.bytes() {
            if c == b'"' {
                output.push(b'"');
            }
            output.push(c);
        }
        output.push(b'"');
    } else {
        output.extend_from_slice(value.as_bytes());
    }
}

fn csv_field_len(value: &str) -> usize {
    if value.contains([',', '"', '\n', '\r']) {
        value
            .len()
            .saturating_add(2)
            .saturating_add(value.bytes().filter(|&c| c == b'"').count())
    } else {
        value.len()
    }
}

pub(super) fn run(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let mut out = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 1,
    };
    let result = (|| -> Result<(), String> {
        let mut csv = false;
        let mut header = false;
        let mut query = None;
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            budget.tick_iteration()?;
            match arg.as_str() {
                "-csv" => csv = true,
                "-header" => header = true,
                "-c" if query.is_none() => query = Some(args.next().ok_or("missing SQL after -c")?),
                _ => return Err(format!("unsupported option: {arg}")),
            }
        }
        if !csv {
            return Err("this native profile requires -csv".into());
        }
        let query = query.ok_or("this native profile requires -c SQL")?;
        let memory = budget.alloc_guard.scope();
        let reserve = |bytes| memory.reserve(bytes).map_err(|_| memory_error(budget));
        // Admit parser strings before making any copies. The parser is flat.
        reserve(query.len().saturating_mul(16))?;
        let mut sql = Sql {
            rest: query,
            budget,
        };
        sql.keyword("select")?;
        let key = sql.identifier()?;
        sql.punctuation(',')?;
        sql.keyword("sum")?;
        sql.punctuation('(')?;
        let value = sql.identifier()?;
        sql.punctuation(')')?;
        sql.keyword("as")?;
        let alias = sql.identifier()?;
        sql.keyword("from")?;
        sql.keyword("read_csv")?;
        sql.punctuation('(')?;
        let path = sql.quoted('\'')?;
        sql.punctuation(')')?;
        sql.keyword("group")?;
        sql.keyword("by")?;
        if !sql.identifier()?.eq_ignore_ascii_case(&key) {
            return Err(SQL_PROFILE.into());
        }
        sql.keyword("order")?;
        sql.keyword("by")?;
        if !sql.identifier()?.eq_ignore_ascii_case(&key) {
            return Err(SQL_PROFILE.into());
        }
        let rest = sql.rest.trim();
        if !rest.is_empty() && rest != ";" {
            return Err(SQL_PROFILE.into());
        }
        if path.is_empty()
            || path == "-"
            || path.contains("://")
            || path.contains(['*', '?', '[', ']', '\0'])
        {
            return Err(
                "read_csv requires one explicit file path in the supplied filesystem".into(),
            );
        }
        let mut stdin = String::new();
        let mut input = CommandInput {
            text: &mut stdin,
            file: None,
        };
        let mut bytes = Vec::new();
        let mut admission = Ok(());
        let read = input.read_operand(&path, cwd, fs, budget, false, |chunk| {
            admission = (|| {
                budget.tick_iteration()?;
                if bytes.len().saturating_add(chunk.len()) > budget.limits.max_input_bytes {
                    return Err(budget.record_exceeded(ShellLimits::limit_error(
                        "maxInputBytes",
                        budget.limits.max_input_bytes,
                    )));
                }
                let required = bytes.len().saturating_add(chunk.len());
                grow(&mut bytes, required, &memory, budget)?;
                bytes.extend_from_slice(chunk);
                Ok(())
            })();
            admission.is_ok()
        });
        admission?;
        read?;
        let text = std::str::from_utf8(&bytes).map_err(|_| "CSV must be UTF-8")?;
        let mut chars = text
            .strip_prefix('\u{feff}')
            .unwrap_or(text)
            .chars()
            .peekable();
        let columns = record(&mut chars, &memory, budget)?.ok_or("CSV is missing its header")?;
        let column = |name: &str| -> Result<usize, String> {
            let mut matches = columns
                .iter()
                .enumerate()
                .filter(|(_, c)| c.eq_ignore_ascii_case(name));
            let (index, _) = matches
                .next()
                .ok_or_else(|| format!("unknown column: {name}"))?;
            if matches.next().is_some() {
                return Err(format!("ambiguous column: {name}"));
            }
            Ok(index)
        };
        let key_index = column(&key)?;
        let value_index = column(&value)?;
        let mut groups = BTreeMap::<Option<String>, Option<i128>>::new();
        loop {
            let row_memory = budget.alloc_guard.scope();
            let Some(mut row) = record(&mut chars, &row_memory, budget)? else {
                break;
            };
            budget.tick_iteration()?;
            if row.len() != columns.len() {
                return Err("invalid CSV: inconsistent row width".into());
            }
            let value = row[value_index].trim();
            let value = if value.is_empty() {
                None
            } else {
                Some(
                    value
                        .parse::<i64>()
                        .map_err(|_| "unsupported amount: native SUM requires BIGINT CSV values")?,
                )
            };
            let key = (!row[key_index].is_empty()).then(|| std::mem::take(&mut row[key_index]));
            let total = match groups.entry(key) {
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    // Bound sparse nodes and splits by charging one full internal
                    // BTreeMap node per distinct group: 11 entries, 12 children,
                    // plus parent/header/alignment space. Owned key bytes transfer
                    // from this record to the command's retained storage.
                    reserve(
                        11 * (size_of::<Option<String>>() + size_of::<Option<i128>>())
                            + 16 * size_of::<usize>()
                            + entry.key().as_ref().map_or(0, String::capacity),
                    )?;
                    entry.insert(None)
                }
            };
            if let Some(value) = value {
                *total = Some(
                    total
                        .unwrap_or(0)
                        .checked_add(i128::from(value))
                        .ok_or("SUM overflow")?,
                );
            }
        }
        // Do not silently apply lexical order where DuckDB would infer a
        // numeric or boolean column. Those typed grouping profiles are absent.
        if groups.keys().any(Option::is_some)
            && (groups
                .keys()
                .flatten()
                .all(|key| key.trim().parse::<f64>().is_ok())
                || groups.keys().flatten().all(|key| {
                    key.eq_ignore_ascii_case("true") || key.eq_ignore_ascii_case("false")
                }))
        {
            return Err("unsupported grouping column: native profile requires text keys".into());
        }
        let mut output = Vec::new();
        if header {
            let required = csv_field_len(&columns[key_index])
                .saturating_add(csv_field_len(&alias))
                .saturating_add(2);
            if required > budget.limits.max_output_bytes {
                return Err(budget.record_exceeded(ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                )));
            }
            grow(&mut output, required, &memory, budget)?;
            csv_field(&columns[key_index], &mut output);
            output.push(b',');
            csv_field(&alias, &mut output);
            output.push(b'\n');
        }
        // DuckDB's default ascending order places NULL after non-NULL keys.
        for (key, total) in groups
            .iter()
            .filter(|(key, _)| key.is_some())
            .chain(groups.iter().filter(|(key, _)| key.is_none()))
        {
            budget.tick_iteration()?;
            // i128 formatting uses at most 39 decimal digits and a sign.
            let _number_memory = memory
                .reserve_temporary(40)
                .map_err(|_| memory_error(budget))?;
            let number = total.map(|total| total.to_string()).unwrap_or_default();
            let required = output
                .len()
                .saturating_add(csv_field_len(key.as_deref().unwrap_or("")))
                .saturating_add(number.len())
                .saturating_add(2);
            if required > budget.limits.max_output_bytes {
                return Err(budget.record_exceeded(ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                )));
            }
            grow(&mut output, required, &memory, budget)?;
            csv_field(key.as_deref().unwrap_or(""), &mut output);
            output.push(b',');
            output.extend_from_slice(number.as_bytes());
            output.push(b'\n');
        }
        budget.check_cancelled()?;
        let output = std::str::from_utf8(&output).expect("CSV output is UTF-8");
        let quoted_bytes = output
            .chars()
            .filter(|&c| crate::vfs::is_stream_byte(c))
            .count();
        // Literal shell byte markers expand from three UTF-8 bytes to nine.
        // shell_text grows a String geometrically: allow its new and old buffers
        // together (at most three times the final encoded length).
        let _encoded_memory = memory
            .reserve_temporary(if quoted_bytes == 0 {
                0
            } else {
                output
                    .len()
                    .saturating_add(quoted_bytes.saturating_mul(6))
                    .saturating_mul(3)
            })
            .map_err(|_| memory_error(budget))?;
        if write(1, &crate::vfs::shell_text(output), &mut out) {
            out.exit_code = 0;
        }
        Ok(())
    })();
    if let Err(error) = result {
        out.stderr = format!("duckdb: {error}\n");
    }
    out
}
