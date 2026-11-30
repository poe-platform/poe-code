/// SQLite accepts unsigned integers (with 32-bit conversion), on/yes and off/no.
/// None requests the shell's nonfatal invalid-value diagnostic.
pub(super) fn boolean_value(argument: &str) -> Option<bool> {
    if argument.eq_ignore_ascii_case("on") || argument.eq_ignore_ascii_case("yes") {
        return Some(true);
    }
    if argument.eq_ignore_ascii_case("off") || argument.eq_ignore_ascii_case("no") {
        return Some(false);
    }
    if argument.is_empty() {
        return None;
    }
    let hexadecimal = argument.starts_with("0x");
    let digits = if hexadecimal {
        &argument[2..]
    } else {
        argument
    };
    let radix = if hexadecimal { 16 } else { 10 };
    let maximum = if hexadecimal {
        u64::MAX
    } else {
        i64::MAX as u64
    };
    let mut value = Some(0u64);
    for byte in digits.bytes() {
        let digit = char::from(byte).to_digit(radix)?;
        value = value
            .and_then(|v| v.checked_mul(u64::from(radix)))
            .and_then(|v| v.checked_add(u64::from(digit)))
            .filter(|&v| v <= maximum);
    }
    Some(value.is_none_or(|v| v as u32 != 0))
}

/// SQLite shell arguments quote only at the start of a word. Backslashes are
/// decoded only inside double quotes, as bytes before interpreting UTF-8.
/// The statement reader has already removed an optional trailing semicolon.
pub(super) fn arguments(line: &str) -> Vec<String> {
    let mut bytes = crate::vfs::stream_string_to_bytes(line);
    let mut end = bytes
        .iter()
        .position(|&byte| byte == 0)
        .unwrap_or(bytes.len());
    while end > 0 && matches!(bytes[end - 1], 9..=13 | 32) {
        end -= 1;
    }
    bytes.truncate(end);
    let mut args = Vec::new();
    let mut i = 0;
    while i < bytes.len() && bytes[i] != 0 {
        while i < bytes.len() && matches!(bytes[i], 9..=13 | 32) {
            i += 1;
        }
        if i == bytes.len() || bytes[i] == 0 {
            break;
        }
        let quote = if matches!(bytes[i], b'\'' | b'"') {
            let quote = bytes[i];
            i += 1;
            Some(quote)
        } else {
            None
        };
        let mut value = Vec::new();
        while i < bytes.len()
            && bytes[i] != 0
            && quote.map_or_else(|| !matches!(bytes[i], 9..=13 | 32), |q| bytes[i] != q)
        {
            let mut byte = bytes[i];
            i += 1;
            if quote == Some(b'"') && byte == b'\\' && i < bytes.len() && bytes[i] != 0 {
                byte = bytes[i];
                i += 1;
                byte = match byte {
                    b'a' => 7,
                    b'b' => 8,
                    b't' => 9,
                    b'n' => 10,
                    b'v' => 11,
                    b'f' => 12,
                    b'r' => 13,
                    b'x' => {
                        let mut value = 0;
                        for _ in 0..2 {
                            let Some(digit) = bytes.get(i).and_then(|b| (*b as char).to_digit(16))
                            else {
                                break;
                            };
                            value = value * 16 + digit as u8;
                            i += 1;
                        }
                        value
                    }
                    b'0'..=b'7' => {
                        let mut value = byte - b'0';
                        for _ in 1..3 {
                            let Some(&digit @ b'0'..=b'7') = bytes.get(i) else {
                                break;
                            };
                            value = value.wrapping_mul(8).wrapping_add(digit - b'0');
                            i += 1;
                        }
                        value
                    }
                    byte => byte,
                };
            }
            value.push(byte);
        }
        if quote.is_some_and(|quote| bytes.get(i) == Some(&quote)) {
            i += 1;
        }
        value.truncate(value.iter().position(|&b| b == 0).unwrap_or(value.len()));
        args.push(crate::vfs::bytes_to_stream_string(&value));
    }
    args
}

/// Dot commands end at a physical newline, independently of SQL quotes/comments.
pub(super) fn statements(input: &str) -> Vec<(usize, usize, String)> {
    let mut statements = Vec::new();
    let mut sql = String::new();
    let mut batch = 0;
    let mut start_line = 1;
    for (line_index, line) in input.split_inclusive('\n').enumerate() {
        if sql.is_empty() {
            start_line = line_index + 1;
        }
        if sql.is_empty()
            && line
                .trim_start_matches(|ch: char| matches!(ch, '\t'..='\r' | ' '))
                .starts_with('.')
        {
            let line = line
                .split('\0')
                .next()
                .unwrap()
                .trim_matches(|ch: char| matches!(ch, '\t'..='\r' | ' '));
            statements.push((
                batch,
                start_line,
                line.strip_suffix(';')
                    .unwrap_or(line)
                    .trim_end_matches(|ch: char| matches!(ch, '\t'..='\r' | ' '))
                    .to_string(),
            ));
            batch += 1;
        } else {
            sql.push_str(line);
            let (parsed, complete) = super::split_sql_stmts(&sql);
            if complete {
                if !parsed.is_empty() {
                    statements.extend(parsed.into_iter().map(|stmt| (batch, start_line, stmt)));
                    batch += 1;
                }
                sql.clear();
            }
        }
    }
    statements.extend(
        super::split_sql_stmts(&sql)
            .0
            .into_iter()
            .map(|stmt| (batch, start_line, stmt)),
    );
    statements
}

/// Convert constraint diagnostics from the engine to the shell's input mode.
pub(super) fn report_constraint(errors: &mut String, error: &str, line: Option<usize>) -> bool {
    let message = error
        .strip_prefix(super::SQL_RAISE_FAIL_PREFIX)
        .unwrap_or(error);
    let message = message
        .strip_prefix("Error: stepping, ")
        .or_else(|| message.strip_prefix("Error: "))
        .unwrap_or(message)
        .trim_end();
    let constraint = message.ends_with(" (19)")
        || [
            "UNIQUE constraint failed",
            "NOT NULL constraint failed",
            "CHECK constraint failed",
            "FOREIGN KEY constraint failed",
        ]
        .iter()
        .any(|prefix| message.starts_with(prefix));
    if let Some(line) =
        line.filter(|_| message.starts_with("bad JSON path:") || message == "malformed JSON")
    {
        errors.push_str(&format!("Runtime error near line {line}: {message}\n"));
        true
    } else if let Some(line) = line.filter(|_| constraint) {
        let message = message.strip_suffix(" (19)").unwrap_or(message);
        errors.push_str(&format!("Runtime error near line {line}: {message} (19)\n"));
        true
    } else {
        errors.push_str(error);
        false
    }
}
