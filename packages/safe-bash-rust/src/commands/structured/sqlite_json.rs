use super::*;

pub(super) fn canonicalize(input: &str, json5: bool, decode: bool) -> Result<String, String> {
    let mut parser = Parser {
        chars: input.chars().collect(),
        index: 0,
        json5,
        decode,
        output: String::new(),
    };
    let parsed = parser.value(0).and_then(|()| parser.space());
    if parsed.is_err() || parser.index != parser.chars.len() {
        return Err("Error: stepping, malformed JSON\n".into());
    }
    Ok(parser.output)
}

pub(super) fn parse(input: &str) -> Result<Vec<JVal>, String> {
    let text = canonicalize(sql_value_text(input), true, true)?;
    let chars: Vec<_> = text.chars().collect();
    parse_json_value(&chars, &mut 0, 1001, |token| {
        Some(JVal::Number(
            token.parse().ok()?,
            Some(std::sync::Arc::new(NumberText::Literal(token.into()))),
        ))
    })
    .map(|value| vec![value])
    .map_err(|_| "Error: stepping, malformed JSON\n".into())
}

pub(super) fn document(input: &str) -> Result<Option<JVal>, String> {
    if input == SQL_NULL {
        return Ok(None);
    }
    let mut values = parse(sql_value_text(input))
        .map_err(|_| "Error: stepping, malformed JSON\n".to_string())?;
    if values.len() != 1 {
        return Err("Error: stepping, malformed JSON\n".to_string());
    }
    Ok(values.pop())
}

struct Parser {
    chars: Vec<char>,
    index: usize,
    json5: bool,
    decode: bool,
    output: String,
}

impl Parser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.index).copied()
    }

    fn take(&mut self, c: char) -> bool {
        if self.peek() == Some(c) {
            self.index += 1;
            true
        } else {
            false
        }
    }

    fn space(&mut self) -> Result<(), ()> {
        while let Some(c) = self.peek() {
            if matches!(c, ' ' | '\t' | '\n' | '\r')
                || self.json5
                    && (matches!(c, '\u{b}' | '\u{c}' | '\u{feff}')
                        || c.is_whitespace() && !c.is_control())
            {
                self.index += 1;
            } else if self.json5 && c == '/' {
                match self.chars.get(self.index + 1) {
                    Some('/') => {
                        self.index += 2;
                        while self.peek().is_some_and(|c| !matches!(c, '\n' | '\r')) {
                            self.index += 1;
                        }
                    }
                    Some('*') => {
                        self.index += 2;
                        loop {
                            let c = self.peek().ok_or(())?;
                            self.index += 1;
                            if c == '*' && self.take('/') {
                                break;
                            }
                        }
                    }
                    _ => break,
                }
            } else {
                break;
            }
        }
        Ok(())
    }

    fn hex(&mut self, length: usize) -> Result<(), ()> {
        for _ in 0..length {
            let c = self.peek().filter(char::is_ascii_hexdigit).ok_or(())?;
            self.output.push(c);
            self.index += 1;
        }
        Ok(())
    }

    fn string(&mut self) -> Result<(), ()> {
        let quote = self.peek().ok_or(())?;
        self.index += 1;
        self.output.push('"');
        while let Some(c) = self.peek() {
            self.index += 1;
            if c == quote {
                self.output.push('"');
                return Ok(());
            }
            match c {
                '\0' => return Err(()),
                '\\' => {
                    let escape = self.peek().ok_or(())?;
                    self.index += 1;
                    match escape {
                        'u' => {
                            self.output.push_str("\\u");
                            self.hex(4)?;
                        }
                        '"' | '\\' | '/' | 'b' | 'f' | 'n' | 'r' | 't' => {
                            self.output.push('\\');
                            self.output.push(escape);
                        }
                        _ if !self.json5 => return Err(()),
                        'x' => {
                            self.output.push_str("\\u00");
                            self.hex(2)?;
                        }
                        '\'' => self.output.push('\''),
                        // SQLite deliberately renders JSON5 \v as a tab.
                        'v' => {
                            self.output
                                .push_str(if self.decode { "\\u000b" } else { "\\u0009" })
                        }
                        '0' if !self.peek().is_some_and(|c| c.is_ascii_digit()) => {
                            self.output.push_str("\\u0000")
                        }
                        '\r' => {
                            self.take('\n');
                        }
                        '\n' | '\u{2028}' | '\u{2029}' => {}
                        _ => return Err(()),
                    }
                }
                '"' => self.output.push_str("\\\""),
                c if c < ' ' => {
                    if !self.json5 {
                        return Err(());
                    }
                    self.output.push_str(
                        &JVal::Str(c.to_string()).to_json_string(true, false, 0)[1..][..JVal::Str(
                            c.to_string(),
                        )
                        .to_json_string(true, false, 0)
                        .len()
                            - 2],
                    );
                }
                c => self.output.push(c),
            }
        }
        Err(())
    }

    fn key(&mut self) -> Result<(), ()> {
        if self.peek() == Some('"') || self.json5 && self.peek() == Some('\'') {
            return self.string();
        }
        if !self.json5 {
            return Err(());
        }
        self.output.push('"');
        let start = self.index;
        while let Some(c) = self.peek() {
            if c == '\\' {
                self.index += 1;
                if !self.take('u') {
                    return Err(());
                }
                self.output.push_str("\\u");
                self.hex(4)?;
            } else if c.is_ascii_alphabetic()
                || matches!(c, '_' | '$')
                || self.index > start && c.is_ascii_digit()
                || c > '\u{7f}' && !(c.is_whitespace() && !c.is_control()) && c != '\u{feff}'
            {
                self.output.push(c);
                self.index += 1;
            } else {
                break;
            }
        }
        if self.index == start {
            return Err(());
        }
        self.output.push('"');
        Ok(())
    }

    fn value(&mut self, depth: usize) -> Result<(), ()> {
        self.space()?;
        let c = self.peek().ok_or(())?;
        if c == '"' || self.json5 && c == '\'' {
            return self.string();
        }
        if matches!(c, '[' | '{') {
            if depth >= 1000 {
                return Err(());
            }
            self.index += 1;
            self.output.push(c);
            let close = if c == '[' { ']' } else { '}' };
            self.space()?;
            if !self.take(close) {
                loop {
                    if c == '{' {
                        self.key()?;
                        self.space()?;
                        if !self.take(':') {
                            return Err(());
                        }
                        self.output.push(':');
                    }
                    self.value(depth + 1)?;
                    self.space()?;
                    if self.take(close) {
                        break;
                    }
                    if !self.take(',') {
                        return Err(());
                    }
                    self.space()?;
                    if self.json5 && self.take(close) {
                        break;
                    }
                    self.output.push(',');
                }
            }
            self.output.push(close);
            return Ok(());
        }
        for literal in ["true", "false", "null"] {
            if self.chars[self.index..]
                .iter()
                .copied()
                .take(literal.len())
                .eq(literal.chars())
            {
                self.index += literal.len();
                self.output.push_str(literal);
                return Ok(());
            }
        }
        self.number()
    }

    fn number(&mut self) -> Result<(), ()> {
        let negative = self.take('-');
        let positive = !negative && self.json5 && self.take('+');
        let start = self.index;
        if self.json5 {
            for literal in ["infinity", "inf", "qnan", "snan", "nan"] {
                let end = self.index + literal.len();
                if self.chars.get(self.index..end).is_some_and(|chars| {
                    chars
                        .iter()
                        .copied()
                        .eq(literal.chars().zip(chars).map(|(l, c)| {
                            if c.is_ascii_uppercase() {
                                l.to_ascii_uppercase()
                            } else {
                                l
                            }
                        }))
                }) {
                    if literal.ends_with("nan") {
                        if negative || positive {
                            return Err(());
                        }
                        self.output.push_str("null");
                    } else {
                        if negative {
                            self.output.push('-');
                        }
                        self.output.push_str("9e999");
                    }
                    self.index = end;
                    return Ok(());
                }
            }
        }
        if self.json5
            && self.peek() == Some('0')
            && matches!(self.chars.get(self.index + 1), Some('x' | 'X'))
        {
            self.index += 2;
            let start = self.index;
            while self.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
                self.index += 1;
            }
            if self.index == start {
                return Err(());
            }
            let token: String = self.chars[start..self.index].iter().collect();
            if negative {
                self.output.push('-');
            }
            self.output.push_str(
                &u64::from_str_radix(&token, 16)
                    .map(|n| n.to_string())
                    .unwrap_or_else(|_| "9.0e999".into()),
            );
            return Ok(());
        }
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.index += 1;
        }
        let digits = self.index - start;
        if digits > 1 && self.chars[start] == '0' {
            return Err(());
        }
        let dot = self.take('.');
        let fraction = self.index;
        if dot {
            while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                self.index += 1;
            }
        }
        let fraction_digits = self.index - fraction;
        if digits == 0 && (!self.json5 || !dot || fraction_digits == 0)
            || dot && fraction_digits == 0 && !self.json5
        {
            return Err(());
        }
        let mantissa_end = self.index;
        if self.take('e') || self.take('E') {
            if !self.take('-') {
                self.take('+');
            }
            let exponent = self.index;
            while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                self.index += 1;
            }
            if exponent == self.index {
                return Err(());
            }
        }
        if negative {
            self.output.push('-');
        }
        if digits == 0 {
            self.output.push('0');
        }
        self.output.extend(&self.chars[start..mantissa_end]);
        if dot && fraction_digits == 0 {
            self.output.push('0');
        }
        self.output.extend(&self.chars[mantissa_end..self.index]);
        Ok(())
    }
}

pub(super) fn number_type(value: &JVal) -> &'static str {
    match value {
        JVal::Number(_, Some(token)) if !token.text().contains(['.', 'e', 'E']) => "integer",
        _ => "real",
    }
}

pub(super) fn number_value(value: &JVal) -> String {
    if let JVal::Number(number, token) = value {
        if let Some(integer) = token
            .as_ref()
            .and_then(|token| token.text().parse::<i64>().ok())
        {
            return integer.to_string();
        }
        // Keep the REAL storage class while retaining enough digits for SQL operations.
        if *number == 0.0 {
            "0.0".into()
        } else {
            format!("{number:?}")
        }
    } else {
        unreachable!()
    }
}

// Arrow shorthand depends on the SQL storage type, not the spelling of text.
pub(super) fn arrow(left: &str, right: &str, json: bool) -> Result<String, String> {
    if left == SQL_NULL || right == SQL_NULL {
        return Ok(SQL_NULL.to_string());
    }
    let Some(document) = document(sql_value_text(left))? else {
        return Ok(SQL_NULL.to_string());
    };
    let path = if let Ok(index) = right.parse::<i64>() {
        if index < 0 {
            format!("$[#-{}]", index.unsigned_abs())
        } else {
            format!("$[{index}]")
        }
    } else {
        let label = sql_value_text(right);
        if label.starts_with('$') {
            label.to_string()
        } else {
            format!(
                "$.{}",
                JVal::Str(label.to_string()).to_json_string(true, false, 0)
            )
        }
    };
    let Some(segments) = parse_sql_json_path(&path, &document, false)? else {
        return Ok(SQL_NULL.to_string());
    };
    let Some(value) = get_sql_json_path(&document, &segments) else {
        return Ok(SQL_NULL.to_string());
    };
    if json {
        return Ok(sql_text_value(&value.to_json_string(true, false, 0)));
    }
    Ok(match value {
        JVal::Null => SQL_NULL.to_string(),
        JVal::Bool(value) => if *value { "1" } else { "0" }.to_string(),
        JVal::Number(_, _) => number_value(value),
        JVal::Str(value) => sql_text_value(value),
        _ => sql_text_value(&value.to_json_string(true, false, 0)),
    })
}
