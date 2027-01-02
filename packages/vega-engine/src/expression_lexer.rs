#[derive(Clone, Debug, PartialEq)]
pub(super) enum Token {
    Number(f64),
    String(Vec<u16>),
    Name(String),
    Op(String),
    End,
}

pub(super) struct Lexer<'a> {
    source: &'a str,
    pub position: usize,
}
impl<'a> Lexer<'a> {
    pub fn new(source: &'a str) -> Self {
        Self {
            source,
            position: 0,
        }
    }
    fn peek(&self) -> Option<char> {
        self.source[self.position..].chars().next()
    }
    fn take(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.position += c.len_utf8();
        Some(c)
    }
    pub fn next(&mut self) -> Result<Token, String> {
        while self.peek().is_some_and(char::is_whitespace) {
            self.take();
        }
        let start = self.position;
        let Some(c) = self.take() else {
            return Ok(Token::End);
        };
        if c == '\'' || c == '"' {
            return self.string(c).map(Token::String);
        }
        if c.is_ascii_digit() || (c == '.' && self.peek().is_some_and(|c| c.is_ascii_digit())) {
            if c == '0' && matches!(self.peek(), Some('x' | 'X')) {
                self.take();
                let begin = self.position;
                while self.peek().is_some_and(|c| c.is_ascii_hexdigit()) {
                    self.take();
                }
                let n = u64::from_str_radix(&self.source[begin..self.position], 16)
                    .map_err(|_| "Invalid hexadecimal number")?;
                return Ok(Token::Number(n as f64));
            }
            while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                self.take();
            }
            if c != '.' && self.peek() == Some('.') {
                self.take();
                while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                    self.take();
                }
            }
            if matches!(self.peek(), Some('e' | 'E')) {
                self.take();
                if matches!(self.peek(), Some('+' | '-')) {
                    self.take();
                }
                while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                    self.take();
                }
            }
            return self.source[start..self.position]
                .parse()
                .map(Token::Number)
                .map_err(|_| format!("Invalid number at {start}"));
        }
        if c == '_' || c == '$' || c.is_alphabetic() {
            while self
                .peek()
                .is_some_and(|c| c == '_' || c == '$' || c.is_alphanumeric())
            {
                self.take();
            }
            return Ok(Token::Name(self.source[start..self.position].into()));
        }
        for op in [
            "++", "--", "===", "!==", ">>>", "==", "!=", "<=", ">=", "&&", "||", "<<", ">>",
        ] {
            if self.source[start..].starts_with(op) {
                self.position = start + op.len();
                return Ok(Token::Op(op.into()));
            }
        }
        if "()[]{}.,?:+-*/%~!<>&|^".contains(c) {
            Ok(Token::Op(c.to_string()))
        } else {
            Err(format!("Unexpected character {c:?} at {start}"))
        }
    }
    fn string(&mut self, quote: char) -> Result<Vec<u16>, String> {
        let mut out = Vec::new();
        while let Some(c) = self.take() {
            if c == quote {
                return Ok(out);
            }
            if c == '\n' || c == '\r' {
                return Err("Unterminated string".into());
            }
            if c != '\\' {
                out.extend(c.encode_utf16(&mut [0; 2]).iter().copied());
                continue;
            }
            let c = self.take().ok_or("Unterminated string escape")?;
            match c {
                'n' => out.push(10),
                'r' => out.push(13),
                't' => out.push(9),
                'b' => out.push(8),
                'f' => out.push(12),
                'v' => out.push(11),
                '0' => out.push(0),
                'u' | 'x' => {
                    let mut value = 0u16;
                    for _ in 0..if c == 'u' { 4 } else { 2 } {
                        value = value * 16
                            + self
                                .take()
                                .and_then(|c| c.to_digit(16))
                                .ok_or("Invalid hexadecimal escape")?
                                as u16
                    }
                    out.push(value)
                }
                '\n' => {}
                '\r' => {
                    if self.peek() == Some('\n') {
                        self.take();
                    }
                }
                _ => out.extend(c.encode_utf16(&mut [0; 2]).iter().copied()),
            }
        }
        Err("Unterminated string".into())
    }
    // Called after the leading slash has already been consumed as a token.
    pub fn regex(&mut self) -> Result<(String, String), String> {
        let mut source = String::new();
        let mut class = false;
        while let Some(c) = self.take() {
            if c == '\n' || c == '\r' {
                return Err("Unterminated regular expression".into());
            }
            if c == '/' && !class {
                let start = self.position;
                while self.peek().is_some_and(|c| c.is_ascii_alphabetic()) {
                    self.take();
                }
                let flags = &self.source[start..self.position];
                return Ok((source, flags.into()));
            }
            source.push(c);
            if c == '\\' {
                source.push(self.take().ok_or("Unterminated regular expression")?)
            } else if c == '[' {
                class = true
            } else if c == ']' {
                class = false
            }
        }
        Err("Unterminated regular expression".into())
    }
}
