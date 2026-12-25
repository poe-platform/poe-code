use super::{CommandInput, CommandWriter};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::{ExecutionBudget, ShellLimits};
use std::collections::BTreeMap;

const SQL_PROFILE: &str = "unsupported SQL; expected SELECT key, SUM(value) AS total FROM read_csv('path') GROUP BY key ORDER BY key";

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
    budget: &ExecutionBudget,
) -> Result<Option<Vec<String>>, String> {
    if chars.peek().is_none() {
        return Ok(None);
    }
    let mut row = Vec::new();
    loop {
        let mut field = String::new();
        if chars.next_if_eq(&'"').is_some() {
            loop {
                budget.tick_iteration()?;
                let c = chars
                    .next()
                    .ok_or("invalid CSV: unterminated quoted field")?;
                if c == '"' && chars.next_if_eq(&'"').is_none() {
                    break;
                }
                field.push(c);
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
                field.push(c);
                chars.next();
            }
        }
        row.push(field);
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

fn csv_field(value: &str, output: &mut String) {
    if value.contains([',', '"', '\n', '\r']) {
        output.push('"');
        for c in value.chars() {
            if c == '"' {
                output.push('"');
            }
            output.push(c);
        }
        output.push('"');
    } else {
        output.push_str(value);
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
        let reserve = |bytes| {
            memory.reserve(bytes).map_err(|_| {
                budget.record_exceeded(ShellLimits::limit_error(
                    "maxMemoryBytes",
                    budget.limits.max_memory_bytes,
                ))
            })
        };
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
                // Covers retained input, the largest decoded record, tree nodes,
                // keys, integer accumulators and escaped output, even for tiny cells.
                reserve(chunk.len().saturating_mul(256))?;
                bytes
                    .try_reserve_exact(chunk.len())
                    .map_err(|_| "cannot allocate CSV input")?;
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
        let columns = record(&mut chars, budget)?.ok_or("CSV is missing its header")?;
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
        while let Some(row) = record(&mut chars, budget)? {
            budget.tick_iteration()?;
            if row.len() != columns.len() {
                return Err("invalid CSV: inconsistent row width".into());
            }
            let key = (!row[key_index].is_empty()).then(|| row[key_index].clone());
            let total = groups.entry(key).or_default();
            let value = row[value_index].trim();
            if !value.is_empty() {
                let value = value
                    .parse::<i64>()
                    .map_err(|_| "unsupported amount: native SUM requires BIGINT CSV values")?;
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
        let mut output = String::new();
        if header {
            csv_field(&columns[key_index], &mut output);
            output.push(',');
            csv_field(&alias, &mut output);
            output.push('\n');
        }
        // DuckDB's default ascending order places NULL after non-NULL keys.
        for (key, total) in groups
            .iter()
            .filter(|(key, _)| key.is_some())
            .chain(groups.iter().filter(|(key, _)| key.is_none()))
        {
            budget.tick_iteration()?;
            csv_field(key.as_deref().unwrap_or(""), &mut output);
            output.push(',');
            if let Some(total) = total {
                output.push_str(&total.to_string());
            }
            output.push('\n');
            if output.len() > budget.limits.max_output_bytes {
                return Err(budget.record_exceeded(ShellLimits::limit_error(
                    "maxOutputBytes",
                    budget.limits.max_output_bytes,
                )));
            }
        }
        if output.len() > budget.limits.max_output_bytes {
            return Err(budget.record_exceeded(ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        budget.check_cancelled()?;
        if write(1, &crate::vfs::shell_text(&output), &mut out) {
            out.exit_code = 0;
        }
        Ok(())
    })();
    if let Err(error) = result {
        out.stderr = format!("duckdb: {error}\n");
    }
    out
}
