use super::*;

// SQLite accepts JSON5 only at its JSON boundary; jq's parser stays independent.
pub(super) fn parse(input: &str, json5: bool) -> Result<JVal, String> {
    let mut parser = Parser {
        chars: input.chars().collect(),
        pos: 0,
        json5,
    };
    let value = parser.value(0)?;
    parser.space()?;
    if parser.pos != parser.chars.len() {
        return Err("trailing input".into());
    }
    Ok(value)
}

struct Parser {
    chars: Vec<char>,
    pos: usize,
    json5: bool,
}

impl Parser {
    fn peek(&self) -> char {
        self.chars.get(self.pos).copied().unwrap_or('\0')
    }
    fn take(&mut self, c: char) -> bool {
        if self.pos < self.chars.len() && self.peek() == c {
            self.pos += 1;
            true
        } else {
            false
        }
    }
    fn space(&mut self) -> Result<(), String> {
        loop {
            while self.pos < self.chars.len()
                && (matches!(self.peek(), ' ' | '\t' | '\r' | '\n')
                    || self.json5
                        && (self.peek().is_whitespace() && self.peek() != '\u{85}'
                            || self.peek() == '\u{feff}'))
            {
                self.pos += 1;
            }
            if !self.json5 || self.peek() != '/' {
                return Ok(());
            }
            match self.chars.get(self.pos + 1) {
                Some('/') => {
                    self.pos += 2;
                    while self.pos < self.chars.len() && !matches!(self.peek(), '\r' | '\n') {
                        self.pos += 1;
                    }
                }
                Some('*') => {
                    self.pos += 2;
                    while self.pos + 1 < self.chars.len()
                        && !(self.peek() == '*' && self.chars[self.pos + 1] == '/')
                    {
                        self.pos += 1;
                    }
                    if self.pos + 1 >= self.chars.len() {
                        return Err("unterminated comment".into());
                    }
                    self.pos += 2;
                }
                _ => return Ok(()),
            }
        }
    }
    fn string(&mut self) -> Result<String, String> {
        let quote = self.peek();
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.chars.len() {
            let c = self.peek();
            self.pos += 1;
            if c == quote {
                return Ok(out);
            }
            if c == '\\' {
                let escaped = self.peek();
                if self.json5
                    && matches!(
                        escaped,
                        '\'' | 'v' | '0' | 'x' | '\n' | '\r' | '\u{2028}' | '\u{2029}'
                    )
                {
                    self.pos += 1;
                    match escaped {
                        '\'' => out.push('\''),
                        'v' => out.push('\u{b}'),
                        '0' => {
                            if self.peek().is_ascii_digit() {
                                return Err("invalid escape".into());
                            }
                            out.push('\0');
                        }
                        'x' => {
                            let mut n = 0;
                            for _ in 0..2 {
                                n = n * 16
                                    + self.peek().to_digit(16).ok_or("invalid hex escape")?;
                                self.pos += 1;
                            }
                            out.push(char::from_u32(n).unwrap());
                        }
                        '\r' => {
                            self.take('\n');
                        }
                        _ => {}
                    }
                } else {
                    let mut rest = self.chars[self.pos..].iter().copied();
                    out.push(json_escape(&mut rest).ok_or("invalid escape")?);
                    self.pos = self.chars.len() - rest.len();
                }
            } else {
                if c == '\0' || (!self.json5 && c < ' ') {
                    return Err("invalid string control".into());
                }
                out.push(c);
            }
        }
        Err("unterminated string".into())
    }
    fn key(&mut self) -> Result<String, String> {
        if self.peek() == '"' || self.json5 && self.peek() == '\'' {
            return self.string();
        }
        if !self.json5 {
            return Err("expected quoted key".into());
        }
        let mut out = String::new();
        loop {
            let c = if self.peek() == '\\' {
                self.pos += 1;
                if self.peek() != 'u' {
                    return Err("invalid key escape".into());
                }
                let mut rest = self.chars[self.pos..].iter().copied();
                let c = json_escape(&mut rest).ok_or("invalid key escape")?;
                self.pos = self.chars.len() - rest.len();
                c
            } else {
                let c = self.peek();
                if !(c.is_ascii_alphabetic()
                    || matches!(c, '_' | '$')
                    || c as u32 > 0x7f && !c.is_whitespace()
                    || !out.is_empty() && c.is_ascii_digit())
                {
                    break;
                }
                self.pos += 1;
                c
            };
            if !(c.is_ascii_alphabetic()
                || matches!(c, '_' | '$')
                || c as u32 > 0x7f && !c.is_whitespace()
                || !out.is_empty() && c.is_ascii_digit())
            {
                return Err("invalid key".into());
            }
            out.push(c);
        }
        if out.is_empty() {
            Err("expected key".into())
        } else {
            Ok(out)
        }
    }
    fn value(&mut self, depth: usize) -> Result<JVal, String> {
        self.space()?;
        match self.peek() {
            '[' | '{' => {
                if depth >= 1000 {
                    return Err("document nesting limit exceeded".into());
                }
                let object = self.take('{');
                if !object {
                    self.pos += 1;
                }
                let end = if object { '}' } else { ']' };
                let mut entries = Vec::new();
                let mut items = Vec::new();
                self.space()?;
                if !self.take(end) {
                    loop {
                        if object {
                            let key = self.key()?;
                            self.space()?;
                            if !self.take(':') {
                                return Err("expected colon".into());
                            }
                            entries.push((key, self.value(depth + 1)?));
                        } else {
                            items.push(self.value(depth + 1)?);
                        }
                        self.space()?;
                        if self.take(end) {
                            break;
                        }
                        if !self.take(',') {
                            return Err("expected comma".into());
                        }
                        self.space()?;
                        if self.json5 && self.take(end) {
                            break;
                        }
                    }
                }
                Ok(if object {
                    JVal::Object(entries)
                } else {
                    JVal::Array(items)
                })
            }
            '"' => self.string().map(JVal::Str),
            '\'' if self.json5 => self.string().map(JVal::Str),
            _ => {
                let start = self.pos;
                while self.pos < self.chars.len()
                    && !self.peek().is_whitespace()
                    && self.peek() != '\u{feff}'
                    && !matches!(self.peek(), ',' | ']' | '}' | '/')
                {
                    self.pos += 1;
                }
                let token: String = self.chars[start..self.pos].iter().collect();
                match token.as_str() {
                    "null" => Ok(JVal::Null),
                    "true" => Ok(JVal::Bool(true)),
                    "false" => Ok(JVal::Bool(false)),
                    _ => self.number(&token),
                }
            }
        }
    }
    fn number(&self, token: &str) -> Result<JVal, String> {
        let negative = token.starts_with('-');
        let unsigned = token.strip_prefix(['-', '+']).unwrap_or(token);
        let literal = if self.json5
            && ["nan", "qnan", "snan"]
                .iter()
                .any(|name| token.eq_ignore_ascii_case(name))
        {
            return Ok(JVal::Null);
        } else if self.json5
            && (unsigned.eq_ignore_ascii_case("inf") || unsigned.eq_ignore_ascii_case("infinity"))
        {
            if negative {
                "-9e999".into()
            } else {
                "9e999".into()
            }
        } else if self.json5 && (unsigned.starts_with("0x") || unsigned.starts_with("0X")) {
            let digits = &unsigned[2..];
            if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("invalid hex number".into());
            }
            match u64::from_str_radix(digits, 16) {
                Ok(integer) => format!("{}{integer}", if negative { "-" } else { "" }),
                Err(_) => if negative { "-9.0e999" } else { "9.0e999" }.into(),
            }
        } else {
            if !self.json5 && token.starts_with('+') {
                return Err("invalid number".into());
            }
            let mut chars = unsigned.chars().peekable();
            let mut integer = String::new();
            while chars.peek().is_some_and(char::is_ascii_digit) {
                integer.push(chars.next().unwrap());
            }
            if integer.len() > 1 && integer.starts_with('0') {
                return Err("leading zero".into());
            }
            let dot = chars.next_if_eq(&'.').is_some();
            let mut fraction = String::new();
            if dot {
                while chars.peek().is_some_and(char::is_ascii_digit) {
                    fraction.push(chars.next().unwrap());
                }
            }
            if integer.is_empty() && fraction.is_empty()
                || !self.json5 && (integer.is_empty() || dot && fraction.is_empty())
            {
                return Err("invalid number".into());
            }
            let mut exponent = String::new();
            if chars.peek().is_some_and(|c| matches!(c, 'e' | 'E')) {
                exponent.push(chars.next().unwrap());
                if chars.peek().is_some_and(|c| matches!(c, '+' | '-')) {
                    exponent.push(chars.next().unwrap());
                }
                let before = exponent.len();
                while chars.peek().is_some_and(char::is_ascii_digit) {
                    exponent.push(chars.next().unwrap());
                }
                if exponent.len() == before {
                    return Err("invalid exponent".into());
                }
            }
            if chars.next().is_some() {
                return Err("invalid number".into());
            }
            format!(
                "{}{}{}{}{}",
                if negative { "-" } else { "" },
                if integer.is_empty() { "0" } else { &integer },
                if dot { "." } else { "" },
                if dot && fraction.is_empty() {
                    "0"
                } else {
                    &fraction
                },
                exponent
            )
        };
        Ok(JVal::Number(
            literal.parse().map_err(|_| "invalid number")?,
            Some(std::sync::Arc::new(NumberText::Literal(
                literal.into_boxed_str(),
            ))),
        ))
    }
}
