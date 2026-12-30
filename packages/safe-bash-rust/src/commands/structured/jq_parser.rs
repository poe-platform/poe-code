//! Compile-time syntax and binding checks. jq compiles the entire program before
//! opening its inputs, including definitions and branches that will never execute.
use crate::ExecutionBudget;
use super::{JqScope, FuseFileSystem, resolve_posix_path};
use std::{borrow::Cow, ops::Range};

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Name,
    Number,
    Location,
    Symbol,
    Quote,
    Text,
    Interpolate,
    EndInterpolation,
    EndQuote,
    End,
}

#[derive(Clone, Copy)]
struct Token<'a> {
    kind: Kind,
    text: &'a str,
    at: usize,
    line: usize,
}

pub(super) fn starts_number(source: &str) -> bool {
    matches!(
        source.as_bytes(),
        [b'0'..=b'9', ..] | [b'.', b'0'..=b'9', ..]
    )
}

struct Lexer<'a> {
    source: &'a str,
    pos: usize,
    line: usize,
    line_at: usize,
    string: bool,
    parentheses: Vec<usize>,
    comments: Vec<std::ops::Range<usize>>,
}

impl<'a> Lexer<'a> {
    fn new(source: &'a str) -> Self {
        Self {
            source,
            pos: 0,
            line: 1,
            line_at: 0,
            string: false,
            parentheses: Vec::new(),
            comments: Vec::new(),
        }
    }
    fn next_yq(&mut self) -> Result<Token<'a>, String> {
        let mut token = self.next()?;
        if token.text == "=" && self.source.as_bytes().get(self.pos) == Some(&b'c') {
            self.pos += 1;
            token.text = &self.source[token.at..self.pos];
        }
        if token.text == "*" {
            while matches!(
                self.source.as_bytes().get(self.pos),
                Some(b'+' | b'd' | b'?' | b'n')
            ) {
                self.pos += 1;
            }
            token.text = &self.source[token.at..self.pos];
        }
        Ok(token)
    }
    fn next(&mut self) -> Result<Token<'a>, String> {
        let bytes = self.source.as_bytes();
        loop {
            let at = self.pos;
            let kind = if self.string {
                match bytes.get(at) {
                    None => return Err(self.unterminated()),
                    Some(b'"') => {
                        self.pos += 1;
                        self.string = false;
                        Kind::EndQuote
                    }
                    Some(b'\\') if bytes.get(at + 1) == Some(&b'(') => {
                        self.pos += 2;
                        self.string = false;
                        self.parentheses.push(0);
                        Kind::Interpolate
                    }
                    _ => {
                        let mut escaped = false;
                        loop {
                            match bytes.get(self.pos) {
                                Some(b'"') => break,
                                Some(b'\\') if bytes.get(self.pos + 1) == Some(&b'(') => break,
                                Some(b'\\') => {
                                    escaped = true;
                                    self.pos += 2;
                                }
                                Some(_) => self.pos += 1,
                                None => return Err(self.unterminated()),
                            }
                        }
                        if escaped {
                            let mut chars = self.source[at..self.pos].chars();
                            while let Some(c) = chars.next() {
                                if c == '\\' && super::json_escape(&mut chars).is_none() {
                                    return Err(format!(
                                        "invalid string at offset {}",
                                        self.source[..at - 1].encode_utf16().count()
                                    ));
                                }
                            }
                        }
                        Kind::Text
                    }
                }
            } else if at == bytes.len() {
                if !self.parentheses.is_empty() {
                    return Err(self.unterminated());
                }
                Kind::End
            } else {
                let b = bytes[at];
                if b.is_ascii_whitespace() {
                    self.pos += 1;
                    continue;
                }
                if b == b'#' {
                    self.pos = self.source[at..].find('\n').map_or(bytes.len(), |n| at + n);
                    self.comments.push(at..self.pos);
                    continue;
                }
                if self.source[at..].starts_with("$__loc__")
                    && !bytes.get(at + 8).is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
                {
                    self.pos += 8;
                    Kind::Location
                } else if b.is_ascii_alphabetic() || b == b'_' {
                    self.pos += 1;
                    while bytes
                        .get(self.pos)
                        .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
                    {
                        self.pos += 1;
                    }
                    Kind::Name
                } else if starts_number(&self.source[at..]) {
                    while bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                        self.pos += 1;
                    }
                    if bytes.get(self.pos) == Some(&b'.') {
                        self.pos += 1;
                        while bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                            self.pos += 1;
                        }
                    }
                    if matches!(bytes.get(self.pos), Some(b'e' | b'E')) {
                        let mut i = self.pos + 1;
                        if matches!(bytes.get(i), Some(b'+' | b'-')) {
                            i += 1;
                        }
                        if bytes.get(i).is_some_and(u8::is_ascii_digit) {
                            self.pos = i + 1;
                            while bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                                self.pos += 1;
                            }
                        }
                    }
                    Kind::Number
                } else if b == b'"' {
                    self.pos += 1;
                    self.string = true;
                    Kind::Quote
                } else if b == b')' && self.parentheses.last() == Some(&0) {
                    self.pos += 1;
                    self.parentheses.pop();
                    self.string = true;
                    Kind::EndInterpolation
                } else {
                    if let Some(level) = self.parentheses.last_mut() {
                        if b == b'(' {
                            *level += 1;
                        } else if b == b')' {
                            *level -= 1;
                        }
                    }
                    if let Some(op) = [
                        "?//", "//=", "..", "::", "|=", "+=", "-=", "*=", "/=", "%=", "==", "!=",
                        "<=", ">=", "//",
                    ]
                    .iter()
                    .find(|op| self.source[at..].starts_with(**op))
                    {
                        self.pos += op.len();
                    } else if b"@.[]{}(),:;?$|+*/%<>=-".contains(&b) {
                        self.pos += 1;
                    } else if let Some(ch) = self.source[at..]
                        .chars()
                        .next()
                        .filter(|c| c.is_whitespace() || *c == '\u{feff}')
                    {
                        self.pos += ch.len_utf8();
                        continue;
                    } else {
                        return Err(format!(
                            "unexpected character at offset {}",
                            self.source[..at].encode_utf16().count()
                        ));
                    }
                    Kind::Symbol
                }
            };
            self.line += bytes[self.line_at..at].iter().filter(|b| **b == b'\n').count();
            self.line_at = at;
            return Ok(Token {
                kind,
                text: &self.source[at..self.pos],
                at,
                line: self.line,
            });
        }
    }
    fn unterminated(&self) -> String {
        format!(
            "unterminated string or interpolation at offset {}",
            self.source.encode_utf16().count() + self.pos.saturating_sub(self.source.len())
        )
    }
}

fn precedence(op: &str, yq: bool) -> Option<u8> {
    Some(match op {
        "|" => 1,
        "," => 2,
        // Mike yq binds fallback inside assignments; jq binds it outside.
        "//" => {
            if yq { 4 } else { 3 }
        }
        "=" | "|=" | "+=" | "-=" | "*=" | "/=" | "%=" | "//=" => {
            if yq { 3 } else { 4 }
        }
        "=c" if yq => 3,
        "or" => 5,
        "and" => 6,
        "==" | "!=" => 7,
        "<" | ">" | "<=" | ">=" => 8,
        "+" | "-" => 9,
        "*" | "/" | "%" => if yq { 9 } else { 10 },
        _ if yq && op.starts_with('*') => 9,
        _ => return None,
    })
}

pub(super) fn validate_yq_operations(
    source: &str,
    disable_env_ops: bool,
    disable_file_ops: bool,
) -> Result<(), String> {
    if !disable_env_ops && !disable_file_ops {
        return Ok(());
    }
    let mut lexer = Lexer::new(source);
    let mut previous = "";
    let mut before_previous = "";
    loop {
        let token = lexer.next_yq()?;
        if token.kind == Kind::End {
            return Ok(());
        }
        let raw_name = matches!(previous, "$" | ".")
            || previous == "(" && matches!(before_previous, "env" | "strenv");
        if token.kind == Kind::Name && !raw_name {
            if disable_env_ops && matches!(token.text, "env" | "strenv" | "envsubst") {
                return Err("env operations have been disabled".into());
            }
            if disable_file_ops
                && matches!(token.text, "load" | "load_str" | "load_xml" | "load_props" | "load_base64")
            {
                return Err("file operations have been disabled".into());
            }
        }
        before_previous = previous;
        previous = token.text;
    }
}

pub(super) fn prepare_yq(source: &str, depth: usize) -> Result<Cow<'_, str>, String> {
    if depth >= 128 {
        return Err("maxAstDepth limit exceeded".into());
    }
    let mut lexer = Lexer::new(source);
    let mut prepared = String::new();
    let mut copied = 0;
    let mut comments = 0;
    let mut previous_number = false;
    let mut can_end = false;
    let mut unary_minus = false;
    let mut syntax_error = None;
    let mut previous = "";
    let mut before_previous = "";
    let mut lexical_error = None;
    loop {
        let next = lexer.next_yq();
        for comment in &lexer.comments[comments..] {
            prepared.push_str(&source[copied..comment.start]);
            copied = comment.end;
        }
        comments = lexer.comments.len();
        let Ok(token) = next else { break };
        let prior = previous;
        let before_prior = before_previous;
        before_previous = previous;
        previous = token.text;
        if prior == "="
            && (token.kind == Kind::End || matches!(token.text, ")" | "]" | "}" | "|" | "," | ";"))
        {
            syntax_error.get_or_insert("'=' expects 2 args but there is 1");
        }
        if matches!(token.text, "/=" | "//=") || token.text == "=" && matches!(prior, "/" | "//") {
            syntax_error.get_or_insert(if token.text == "//=" || prior == "//" {
                "'//' expects 2 args but there is 1"
            } else {
                "'/' expects 2 args but there is 1"
            });
        }
        if (token.text == "to_json" || token.text == "@" && source[lexer.pos..].starts_with("json"))
            && !matches!(prior, "$" | ".")
            && !(prior == "(" && matches!(before_prior, "env" | "strenv"))
        {
            let compact = token.text == "@";
            if compact {
                lexer.pos += 4;
            }
            let mut indent = if compact { 0 } else { 2 };
            if source[lexer.pos..].trim_start().starts_with('(') {
                if !source[lexer.pos..].starts_with('(') {
                    return Err("bad expression, please check expression syntax".into());
                }
                let start = lexer.pos + 1;
                let end = source[start..].find(')').map(|end| start + end)
                    .ok_or("bad expression, please check expression syntax")?;
                let digits = &source[start..end];
                if !digits.bytes().all(|byte| byte.is_ascii_digit()) || compact && !digits.is_empty() {
                    return Err("bad expression, please check expression syntax".into());
                }
                if !digits.is_empty() {
                    indent = digits.parse::<i64>().map_err(|_| format!(
                        "strconv.ParseInt: parsing \"{digits}\": value out of range"
                    ))?;
                }
                lexer.pos = end + 1;
            }
            prepared.push_str(&source[copied..token.at]);
            prepared.push_str(&format!("to_json({indent})"));
            copied = lexer.pos;
            can_end = true;
            previous_number = false;
            continue;
        }
        if token.kind == Kind::Name
            && matches!(token.text, "env" | "strenv")
            && !matches!(prior, "$" | ".")
            && !(prior == "(" && matches!(before_prior, "env" | "strenv"))
            && !source[lexer.pos..].starts_with('(')
            && source[lexer.pos..].trim_start().starts_with('(')
        {
            return Err(yq_lexer_error(source, token.at));
        }
        if token.kind == Kind::Name
            && !matches!(prior, "$" | ".")
            && !(prior == "(" && matches!(before_prior, "env" | "strenv"))
            && !matches!(
                token.text,
                "true"
                    | "false"
                    | "null"
                    | "and"
                    | "or"
                    | "as"
                    | "ireduce"
                    | "tag"
                    | "kind"
                    | "style"
                    | "head_comment"
                    | "line_comment"
                    | "foot_comment"
                    | "anchor"
                    | "alias"
                    | "documentIndex"
                    | "document_index"
                    | "di"
                    | "fileIndex"
                    | "file_index"
                    | "fi"
                    | "filename"
                    | "parent"
                    | "key"
                    | "is_key"
                    | "iskey"
                    | "sort_keys"
                    | "omit"
                    | "strenv"
                    | "envsubst"
                    | "any_c"
                    | "all_c"
                    | "to_number"
                    | "to_string"
                    | "format_datetime"
                    | "from_json"
                    | "from_yaml"
                    | "upcase"
                    | "downcase"
                    | "load"
                    | "load_str"
                    | "load_xml"
                    | "load_props"
                    | "load_base64"
            )
            && !(0..=3).any(|arity| builtin(token.text, arity))
        {
            lexical_error.get_or_insert_with(|| yq_lexer_error(source, token.at));
        }
        let negative = unary_minus;
        unary_minus = token.text == "-" && !can_end;
        if token.text == "-" {
            let signed_number = source
                .as_bytes()
                .get(lexer.pos)
                .is_some_and(u8::is_ascii_digit);
            if can_end && signed_number {
                syntax_error.get_or_insert("bad expression, please check expression syntax");
            } else if !can_end && !signed_number {
                syntax_error.get_or_insert("'-' expects 2 args but there is 1");
            }
        }
        can_end = matches!(token.kind, Kind::Number | Kind::Quote | Kind::Name)
            && !matches!(token.text, "and" | "or" | "as" | "ireduce")
            || matches!(token.text, "." | ".." | ")" | "]" | "}");
        if previous_number && token.text.starts_with('.') {
            return Err("bad expression, please check expression syntax".into());
        }
        previous_number = token.kind == Kind::Number && !token.text.starts_with('.');
        if (token.kind == Kind::Number || token.kind == Kind::Symbol)
            && token.text.starts_with('.')
            && !source[token.at + 1..].starts_with('"')
        {
            // yq permits arithmetic characters inside unquoted dot-path keys.
            let key = &source[token.at + 1..];
            let end = key
                .find([
                    ' ', ';', '}', '{', ':', '[', ']', ',', '|', '.', '(', ')', '=', '\n', '!',
                ])
                .unwrap_or(key.len());
            if end > 0 {
                lexer.pos = token.at + 1 + end;
                let raw = &key[..end];
                let key = raw.strip_suffix('?').unwrap_or(raw);
                if !key
                    .as_bytes()
                    .first()
                    .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
                    || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                {
                    prepared.push_str(&source[copied..token.at]);
                    prepared.push('.');
                    prepared
                        .push_str(&super::JVal::Str(key.to_owned()).to_json_string(true, false, 0));
                    if raw.ends_with('?') {
                        prepared.push('?');
                    }
                    copied = lexer.pos;
                }
                continue;
            }
        }
        match token.kind {
            Kind::End => break,
            Kind::Quote => {
                let start = lexer.pos;
                let mut chars = source[start..].char_indices();
                let mut end = None;
                while let Some((at, character)) = chars.next() {
                    if character == '\\' {
                        chars.next();
                    } else if character == '"' {
                        end = Some(start + at);
                        break;
                    }
                }
                let Some(end) = end else { break };
                let raw = &source[start..end];
                let string = if source[..token.at].ends_with('.') {
                    super::JVal::Str(raw.to_owned()).to_json_string(true, false, 0)
                } else {
                    yq_string(raw, depth)?
                };
                lexer.pos = end + 1;
                lexer.string = false;
                if string != source[token.at..lexer.pos] {
                    prepared.push_str(&source[copied..token.at]);
                    prepared.push_str(&string);
                    copied = lexer.pos;
                }
            }
            Kind::Number if !token.text.starts_with('.') => {
                if token.text == "0" && source[token.at + 1..].starts_with(['x', 'X']) {
                    let start = token.at + 2;
                    let end = source[start..]
                        .find(|c: char| !c.is_ascii_hexdigit())
                        .map_or(source.len(), |length| start + length);
                    if start == end || source[..token.at].ends_with('-') {
                        return Err(yq_lexer_error(source, token.at + 1));
                    }
                    let digits = &source[start..end];
                    if i64::from_str_radix(digits, 16).is_err() {
                        return Err(format!(
                            "strconv.ParseInt: parsing \"{digits}\": value out of range"
                        ));
                    }
                    if negative {
                        return Err("'-' expects 2 args but there is 1".into());
                    }
                    let tail = source[end..]
                        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                        .next()
                        .unwrap();
                    if tail.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                        && !matches!(
                            tail,
                            "true" | "false" | "null" | "and" | "or" | "as" | "ireduce"
                        )
                        && !(0..=2).any(|arity| builtin(tail, arity))
                    {
                        return Err(yq_lexer_error(source, end));
                    }
                    lexer.pos = end;
                    continue;
                }
                let coefficient = token.text.split(['e', 'E']).next().unwrap();
                // Native yq leaves a dot without following digits outside the number.
                let integer = coefficient.strip_suffix('.').unwrap_or(coefficient);
                if !integer.contains('.') {
                    let start = if source[..token.at].ends_with('-') {
                        token.at - 1
                    } else {
                        token.at
                    };
                    let integer = &source[start..token.at + integer.len()];
                    if integer.parse::<i64>().is_err() {
                        return Err(format!(
                            "strconv.ParseInt: parsing \"{integer}\": value out of range"
                        ));
                    }
                }
                if coefficient.ends_with('.') {
                    return Err("bad expression, please check expression syntax".into());
                }
                let Some(exponent) = token.text.find(['e', 'E']) else {
                    continue;
                };
                let whole = token.text[..exponent].split('.').next().unwrap();
                if whole.len() == 1 && whole != "0" {
                    continue;
                }
                let at = token.at + exponent;
                return Err(yq_lexer_error(source, at));
            }
            _ => {}
        }
    }
    if let Some(error) = lexical_error.or_else(|| syntax_error.map(str::to_owned)) {
        return Err(error);
    }
    if copied == 0 {
        Ok(Cow::Borrowed(source))
    } else {
        prepared.push_str(&source[copied..]);
        Ok(Cow::Owned(prepared))
    }
}

// yq has a small escape alphabet; unknown escapes stay literal. Interpolation
// then consumes escaped backslashes separately, as native yq does.
fn yq_string(raw: &str, depth: usize) -> Result<String, String> {
    let mut decoded = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\\' {
            let escaped = match chars.peek() {
                Some('\\') => Some('\\'),
                Some('"') => Some('"'),
                Some('n') => Some('\n'),
                Some('t') => Some('\t'),
                Some('r') => Some('\r'),
                Some('f') => Some('\u{c}'),
                Some('v') => Some('\u{b}'),
                Some('b') => Some('\u{8}'),
                Some('a') => Some('\u{7}'),
                _ => None,
            };
            if let Some(escaped) = escaped {
                chars.next();
                decoded.push(escaped);
                if escaped == '\\' && chars.peek() == Some(&'(') {
                    decoded.push('\\');
                }
                continue;
            }
        }
        decoded.push(character);
    }
    let mut result = String::from("\"");
    let mut body = String::new();
    let mut chars = decoded.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\\' && chars.peek() == Some(&'(') {
            chars.next();
            let encoded =
                super::JVal::Str(std::mem::take(&mut body)).to_json_string(true, false, 0);
            result.push_str(&encoded[1..encoded.len() - 1]);
            let mut expression = String::new();
            let mut brackets = 0;
            loop {
                let Some(next) = chars.next() else {
                    return Err("bad expression, please check expression syntax".into());
                };
                match next {
                    ')' if brackets == 0 => break,
                    ')' => brackets -= 1,
                    '(' => brackets += 1,
                    '\\' if matches!(chars.peek(), Some(')' | '\\')) => {
                        expression.push(chars.next().unwrap());
                        continue;
                    }
                    _ => {}
                }
                expression.push(next);
            }
            result.push_str("\\(");
            result.push_str(&prepare_yq(&expression, depth + 1)?);
            result.push(')');
        } else {
            if character == '\\' && chars.peek() == Some(&'\\') {
                chars.next();
            }
            body.push(character);
        }
    }
    let encoded = super::JVal::Str(body).to_json_string(true, false, 0);
    result.push_str(&encoded[1..]);
    Ok(result)
}

fn yq_lexer_error(source: &str, at: usize) -> String {
    let prefix = &source[..at];
    let line = prefix.bytes().filter(|b| *b == b'\n').count() + 1;
    let column = prefix.rsplit('\n').next().unwrap().chars().count() + 1;
    let text = yq_lexer_sample(&source[at..]);
    format!("{line}:{column}: lexer: invalid input text {text}")
}

fn yq_lexer_sample(source: &str) -> String {
    use std::fmt::Write;
    let mut sample = String::from("\"");
    for (index, character) in source.chars().take(17).enumerate() {
        if index == 16 {
            sample.push_str("...");
            break;
        }
        match character {
            '"' => sample.push_str("\\\""),
            '\\' => sample.push_str("\\\\"),
            '\x07' => sample.push_str("\\a"),
            '\x08' => sample.push_str("\\b"),
            '\x0c' => sample.push_str("\\f"),
            '\n' => sample.push_str("\\n"),
            '\r' => sample.push_str("\\r"),
            '\t' => sample.push_str("\\t"),
            '\x0b' => sample.push_str("\\v"),
            c if c == ' '
                || matches!(
                    mcp_protocol_rust::unicode::general_category(c).as_bytes()[0],
                    b'L' | b'M' | b'N' | b'P' | b'S'
                ) =>
            {
                sample.push(c)
            }
            c if (c as u32) < 0x80 => {
                let _ = write!(sample, "\\x{:02x}", c as u32);
            }
            c if (c as u32) <= 0xffff => {
                let _ = write!(sample, "\\u{:04x}", c as u32);
            }
            c => {
                let _ = write!(sample, "\\U{:08x}", c as u32);
            }
        }
    }
    sample.push('"');
    sample
}

// The evaluator still accepts source slices (including yq expressions). Use the
// compiler's tokens so exponent signs, strings and nested filters remain intact.
pub(super) enum Binary<'a> {
    Pair(&'a str, &'a str, &'a str),
    LiteralChain { left: &'a str, suffix: &'a str },
}

// Metadata operators are tokens, not suffixes of quoted keys or field names.
pub(super) fn yq_metadata_target<'a>(mut source: &'a str, name: &str) -> Option<&'a str> {
    source = source.trim();
    while super::is_matching_outer_delim(source, '(', ')') {
        source = source[1..source.len() - 1].trim();
    }
    let mut lexer = Lexer::new(source);
    let mut previous = "";
    let mut end = 0;
    loop {
        let token = lexer.next().ok()?;
        if token.kind == Kind::End {
            return None;
        }
        if token.kind == Kind::Name
            && token.text == name
            && !(matches!(previous, "." | "$") && end == token.at)
            && lexer.pos == source.len()
        {
            let target = source[..token.at].trim_end();
            if target.ends_with('|') {
                return (name == "tag").then_some(source);
            }
            return Some(if target.is_empty() { "." } else { target });
        }
        previous = token.text;
        end = token.at + token.text.len();
    }
}

pub(super) fn yq_reduce(source: &str) -> Result<Option<(&str, &str, &str)>, String> {
    if !source.contains("ireduce") {
        return Ok(None);
    }
    let mut lexer = Lexer::new(source);
    let (mut depth, mut strings) = (0usize, 0usize);
    let mut previous = "";
    let mut end = 0;
    loop {
        let token = lexer.next_yq()?;
        match token.kind {
            Kind::End => return Ok(None),
            Kind::Quote => {
                strings += 1;
                continue;
            }
            Kind::EndQuote => {
                strings -= 1;
                continue;
            }
            _ if strings != 0 => continue,
            _ => {}
        }
        match token.text {
            "(" | "[" | "{" => depth += 1,
            ")" | "]" | "}" => depth = depth.saturating_sub(1),
            "as" if depth == 0 && !(matches!(previous, "." | "$") && end == token.at) => {
                let dollar = lexer.next_yq()?;
                let name = lexer.next_yq()?;
                if lexer.next_yq()?.text != "ireduce" {
                    return Ok(None);
                }
                let body = source[lexer.pos..].trim();
                if dollar.text != "$"
                    || name.kind != Kind::Name
                    || name.at != dollar.at + 1
                    || source[..token.at].trim().is_empty()
                    || !super::is_matching_outer_delim(body, '(', ')')
                {
                    return Err("bad expression, please check expression syntax".into());
                }
                return Ok(Some((
                    &source[..token.at],
                    name.text,
                    &body[1..body.len() - 1],
                )));
            }
            _ => {}
        }
        previous = token.text;
        end = token.at + token.text.len();
    }
}

pub(super) fn binary(source: &str, yq: bool) -> Option<Binary<'_>> {
    let mut lexer = Lexer::new(source);
    let mut lowest = u8::MAX;
    let mut root: Option<Token<'_>> = None;
    let mut first_root: Option<Token<'_>> = None;
    let mut chain: Option<usize> = None;
    let single_number = |operand: &str, last: &str| starts_number(last) && operand.trim() == last;
    let (mut depth, mut strings, mut conditions) = (0usize, 0usize, 0usize);
    let mut folds = 0usize;
    let mut can_end = false;
    let mut previous = "";
    let mut end = 0;
    let mut flagged = false;
    loop {
        let t = if yq { lexer.next_yq() } else { lexer.next() }.ok()?;
        flagged |= yq && t.text.starts_with('*') && t.text.len() > 1;
        match t.kind {
            Kind::End => break,
            Kind::Quote => {
                strings += 1;
                continue;
            }
            Kind::EndQuote => {
                strings -= 1;
                can_end = true;
                previous = t.text;
                continue;
            }
            _ if strings != 0 => continue,
            _ => {}
        }
        let property =
            matches!(previous, "." | "$" | "@" | "::") && end == t.at && t.kind == Kind::Name;
        end = t.at + t.text.len();
        if matches!(t.text, "(" | "[" | "{") {
            depth += 1;
        } else if matches!(t.text, ")" | "]" | "}") {
            depth = depth.checked_sub(1)?;
        } else if depth == 0 && !property && t.text == "if" {
            conditions += 1;
        } else if depth == 0 && conditions != 0 && !property && t.text == "end" {
            conditions -= 1;
        } else if !yq
            && depth == 0
            && conditions == 0
            && !property
            && matches!(t.text, "reduce" | "foreach")
        {
            // Generator operators belong to the fold until its binding starts.
            folds += 1;
        } else if depth == 0 && conditions == 0 && !property && folds != 0 && t.text == "as" {
            folds -= 1;
        } else if depth == 0
            && conditions == 0
            && folds == 0
            && !property
            && can_end
            && let Some(prec) = precedence(t.text, yq)
        {
            if prec < lowest || (prec == lowest && prec != if yq { 3 } else { 4 }) {
                if prec < lowest {
                    first_root = Some(t);
                }
                if let Some(prev) = root
                    && prec == lowest
                    && prec >= 9
                    && single_number(&source[prev.at + prev.text.len()..t.at], previous)
                {
                    chain.get_or_insert(prev.at);
                } else {
                    chain = None;
                }
                root = Some(t);
                lowest = prec;
            }
            can_end = false;
            previous = t.text;
            continue;
        }
        // A minus after try/catch starts its operand; property names still end one.
        can_end = (property || !matches!(t.text, "try" | "catch"))
            && (matches!(t.kind, Kind::Name | Kind::Number)
                || matches!(t.text, "." | ".." | ")" | "]" | "}" | "?"));
        previous = t.text;
    }
    let root = root.filter(|_| lowest >= 3)?;
    let right = &source[root.at + root.text.len()..];
    if let Some(start) = chain
        && !flagged
        && single_number(right, previous)
        && (!yq || first_root.is_some_and(|first| first.at == start))
    {
        Some(Binary::LiteralChain {
            left: &source[..start],
            suffix: &source[start..],
        })
    } else {
        let root = if yq && lowest >= 9 { first_root? } else { root };
        Some(Binary::Pair(
            &source[..root.at],
            root.text,
            &source[root.at + root.text.len()..],
        ))
    }
}

// Literal right operands cannot consume input or yield extra values. Apply the
// suffix in source order for jq and from right to left for Mike yq.
pub(super) fn apply_literal_chain(
    mut value: super::JVal,
    suffix: &str,
    max_value_bytes: usize,
    yq: bool,
) -> Result<super::JVal, super::JqFault> {
    let mut lexer = Lexer::new(suffix);
    if yq {
        let max_operands = max_value_bytes / std::mem::size_of::<(&str, &str)>();
        let mut operands = Vec::with_capacity((suffix.len() / 2).min(max_operands));
        loop {
            let op = lexer.next_yq()?;
            if op.kind == Kind::End {
                break;
            }
            let operand = lexer.next()?;
            if operands.len() == max_operands {
                return Err(super::JqFault::Limit("maxMemoryBytes"));
            }
            operands.push((op.text, operand.text));
        }
        let Some((mut op, operand)) = operands.pop() else {
            return Ok(value);
        };
        let mut right = super::yq_sequence::number(operand).ok_or("invalid numeric literal")?;
        let mut spelling = Some(operand);
        while let Some((next_op, operand)) = operands.pop() {
            let left = super::yq_sequence::number(operand).ok_or("invalid numeric literal")?;
            right = super::yq_sequence::arithmetic(
                &left, &right, op, max_value_bytes, ("", ""), (Some(operand), spelling),
            )?;
            spelling = None;
            op = next_op;
        }
        return super::yq_sequence::arithmetic(
            &value, &right, op, max_value_bytes, ("", ""), (None, spelling),
        );
    }
    loop {
        let op = lexer.next()?;
        if op.kind == Kind::End {
            return Ok(value);
        }
        let operand = lexer.next()?;
        let number = super::jq_number::literal(operand.text).ok_or("invalid numeric literal")?;
        value = super::apply_jq_arith(&value, &number, op.text, max_value_bytes)?;
    }
}

pub(super) enum Subscript<'a> {
    Iterate,
    Field(&'a str),
    Index(&'a str),
    Slice(&'a str, &'a str),
}

// Find the final field or bracket operator outside nested expressions and strings.
pub(super) fn subscript(source: &str) -> Result<Option<(&str, Subscript<'_>)>, super::JqFault> {
    if !source.ends_with(']') && !source.contains('.') {
        return Ok(None);
    }
    let mut lexer = Lexer::new(source);
    let (mut depth, mut strings, mut count) = (0usize, 0usize, 0usize);
    let (mut open, mut bracket_base, mut colon) = (0, 0, None);
    let mut definition = false;
    let mut dot = None;
    let base = |pos| {
        if pos == 0 {
            "."
        } else {
            source[..pos].trim_end()
        }
    };
    loop {
        let Ok(t) = lexer.next() else { return Ok(None) };
        match t.kind {
            Kind::End => return Ok(None),
            Kind::Quote => {
                strings += 1;
                continue;
            }
            Kind::EndQuote => {
                strings -= 1;
                if strings == 0
                    && let Some(pos) = dot.take()
                    && t.at + 1 == source.len()
                {
                    return Ok(Some((
                        base(pos),
                        Subscript::Index(source[pos + 1..].trim_start()),
                    )));
                }
                continue;
            }
            _ if strings != 0 => continue,
            _ => {}
        }
        let previous_dot = dot.take();
        if let Some(pos) = previous_dot
            && t.kind == Kind::Name
            && t.at + t.text.len() == source.len()
        {
            return Ok(Some((base(pos), Subscript::Field(t.text))));
        }
        if depth == 0 && matches!(t.text, "." | "[") {
            count += 1;
            if count > 128 {
                return Err(super::JqFault::Limit("maxAstDepth"));
            }
        }
        match t.text {
            "." if depth == 0 => dot = Some(t.at),
            "(" | "[" | "{" => {
                if depth == 0 && t.text == "[" {
                    open = t.at;
                    bracket_base = previous_dot.unwrap_or(t.at);
                    colon = None;
                    definition = false;
                }
                depth += 1;
            }
            ")" | "]" | "}" => {
                if depth == 0 {
                    return Ok(None);
                }
                depth -= 1;
                if depth == 0 && t.text == "]" && t.at + 1 == source.len() && open > 0 {
                    let inner = &source[open + 1..t.at];
                    let op = if inner.trim().is_empty() {
                        Subscript::Iterate
                    } else if let Some(c) = colon {
                        Subscript::Slice(source[open + 1..c].trim(), source[c + 1..t.at].trim())
                    } else {
                        Subscript::Index(inner)
                    };
                    return Ok(Some((base(bracket_base), op)));
                }
            }
            "def" if depth == 1 && !source[..t.at].ends_with(['.', '$']) => definition = true,
            ":" if depth == 1 && definition => definition = false,
            ":" if depth == 1 => colon = Some(t.at),
            _ => {}
        }
    }
}

pub(super) fn fold(source: &str) -> Option<(&str, &str, &str)> {
    let mut lexer = Lexer::new(source);
    let start = lexer.next().ok()?.text.len();
    loop {
        let t = lexer.next().ok()?;
        if t.kind == Kind::End {
            return None;
        }
        if t.kind == Kind::Name && t.text == "as" {
            let mut tail = Lexer::new(&source[t.at + 2..]);
            let pattern = tail.next().ok()?;
            if !matches!(pattern.text, "$" | "[" | "{") {
                continue;
            }
            let mut depth = usize::from(pattern.text != "$");
            loop {
                let token = tail.next().ok()?;
                if token.kind == Kind::End {
                    break;
                }
                if token.kind != Kind::Symbol {
                    continue;
                }
                if token.text == "(" && depth == 0 {
                    let body = &source[t.at + 2 + token.at..];
                    if super::is_matching_outer_delim(body, '(', ')') {
                        return Some((
                            &source[start..t.at],
                            source[t.at + 2 + pattern.at..t.at + 2 + token.at].trim(),
                            &body[1..body.len() - 1],
                        ));
                    }
                    break;
                }
                match token.text {
                    "(" | "[" | "{" => depth += 1,
                    ")" | "]" | "}" => {
                        if depth == 0 {
                            break;
                        }
                        depth -= 1;
                    }
                    _ => {}
                }
            }
        }
    }
}

pub(super) const BUILTINS: &[(std::ops::RangeInclusive<usize>, &[&str])] = &[
    (
        0..=0,
        &[
            "abs",
            "arrays",
            "ascii_downcase",
            "ascii_upcase",
            "atan",
            "booleans",
            "builtins",
            "ceil",
            "cos",
            "debug",
            "empty",
            "env",
            "explode",
            "fabs",
            "floor",
            "from_entries",
            "fromdate",
            "fromdateiso8601",
            "fromjson",
            "gmtime",
            "halt",
            "have_decnum",
            "implode",
            "infinite",
            "input",
            "inputs",
            "isfinite",
            "isinfinite",
            "isnan",
            "iterables",
            "keys",
            "keys_unsorted",
            "leaf_paths",
            "length",
            "log2",
            "ltrim",
            "max",
            "min",
            "mktime",
            "modulemeta",
            "nan",
            "not",
            "nulls",
            "numbers",
            "objects",
            "reverse",
            "round",
            "rtrim",
            "scalars",
            "sin",
            "sort",
            "sqrt",
            "strings",
            "to_entries",
            "todate",
            "todateiso8601",
            "toboolean",
            "tojson",
            "tonumber",
            "tostream",
            "tostring",
            "transpose",
            "trim",
            "type",
            "unique",
            "utf8bytelength",
            "values",
        ],
    ),
    (
        1..=1,
        &[
            "_strindices",
            "bsearch",
            "contains",
            "del",
            "delpaths",
            "endswith",
            "fromstream",
            "getpath",
            "group_by",
            "has",
            "in",
            "index",
            "indices",
            "inside",
            "isempty",
            "join",
            "ltrimstr",
            "map",
            "map_values",
            "max_by",
            "min_by",
            "path",
            "pick",
            "repeat",
            "rindex",
            "rtrimstr",
            "select",
            "sort_by",
            "startswith",
            "strflocaltime",
            "strftime",
            "strptime",
            "trimstr",
            "truncate_stream",
            "unique_by",
            "walk",
            "with_entries",
        ],
    ),
    (
        1..=2,
        &[
            "IN", "INDEX", "capture", "match", "nth", "scan", "split", "splits", "test",
        ],
    ),
    (2..=2, &["JOIN", "limit", "pow", "skip", "setpath", "until", "while"]),
    (
        0..=1,
        &[
            "add",
            "combinations",
            "error",
            "first",
            "flatten",
            "halt_error",
            "last",
            "paths",
        ],
    ),
    (1..=3, &["range"]),
    (2..=3, &["gsub", "sub"]),
    (0..=2, &["all", "any", "recurse"]),
];

fn builtin(name: &str, arity: usize) -> bool {
    BUILTINS
        .iter()
        .any(|(arities, names)| arities.contains(&arity) && names.contains(&name))
}

struct Missing<'a> {
    at: usize,
    name: Cow<'a, str>,
    arity: usize,
}

struct Parser<'a, 'b> {
    arguments: &'b std::collections::BTreeMap<String, super::JVal>,
    lexer: Lexer<'a>,
    current: Token<'a>,
    previous: Token<'a>,
    variables: Vec<&'a str>,
    labels: Vec<&'a str>,
    signatures: Vec<(&'a str, usize)>,
    missing: Vec<Missing<'a>>,
    definition_errors: Vec<Vec<Missing<'a>>>,
    reads_input: bool,
    allow_unbound: bool,
    depth: usize,
    replacements: Vec<(Range<usize>, String)>,
}

impl<'a, 'b: 'a> Parser<'a, 'b> {
    fn new(mut lexer: Lexer<'a>, scope: &'b JqScope<'_>) -> Result<Self, String> {
        let current = lexer.next()?;
        Ok(Self {
            lexer,
            current,
            previous: current,
            arguments: &scope.bindings,
            signatures: scope
                .functions
                .iter()
                .flat_map(|(name, overloads)| {
                    overloads.keys().map(move |&arity| (name.as_str(), arity))
                })
                .collect(),
            missing: Vec::new(),
            definition_errors: Vec::new(),
            reads_input: false,
            allow_unbound: false,
            variables: Vec::new(),
            labels: Vec::new(),
            depth: 0,
            replacements: Vec::new(),
        })
    }
    fn take(&mut self) -> Result<Token<'a>, String> {
        if self.current.kind == Kind::End {
            return Ok(self.current);
        }
        self.previous = self.current;
        self.current = self.lexer.next()?;
        Ok(self.previous)
    }
    fn accept(&mut self, token: &str) -> Result<bool, String> {
        if self.current.text == token {
            self.take()?;
            Ok(true)
        } else {
            Ok(false)
        }
    }
    fn fail(&self, message: &str) -> String {
        format!(
            "{message} at offset {}",
            self.lexer.source[..self.current.at].encode_utf16().count()
        )
    }
    fn expect(&mut self, token: &str) -> Result<(), String> {
        if self.accept(token)? {
            Ok(())
        } else {
            Err(self.fail(&format!("expected '{token}'")))
        }
    }
    fn name(&mut self, what: &str) -> Result<&'a str, String> {
        let tok = self.take()?;
        if tok.kind == Kind::Name {
            Ok(tok.text)
        } else {
            Err(self.fail(what))
        }
    }
    fn variable(&mut self) -> Result<(), String> {
        let start = self.current.at;
        let mut name = Cow::Borrowed(self.name("expected variable name")?);
        if self.accept("::")? {
            let member = self.name("expected namespace member")?;
            name = Cow::Owned(format!("{name}::{member}"));
            let end = self.previous.at + self.previous.text.len();
            // The replacement already removes comments inside the qualified name.
            self.lexer.comments.retain(|range| range.start < start || range.end > end);
            self.replacements.push((start..end, name.to_string()));
        }
        if name != "ENV"
            && !self.allow_unbound
            && !self.variables.contains(&name.as_ref())
            && !self.arguments.contains_key(name.as_ref())
        {
            return Err(self.fail(&format!("undefined variable ${name}")));
        }
        Ok(())
    }
    fn location(&mut self, token: Token, shorthand: bool) {
        // Resolve before definitions are extracted and evaluation slices the
        // program, so a location always describes its original source site.
        let value = format!(r#"({{"file":"<top-level>","line":{}}})"#, token.line);
        self.replacements.push((
            token.at..token.at + token.text.len(),
            if shorthand { format!("__loc__: {value}") } else { value },
        ));
    }
    fn syntax(&self, tok: Token, end: bool) -> String {
        let (name, at) = match tok.kind {
            Kind::End => ("end of file".into(), self.previous.at),
            Kind::Name => ("IDENT".into(), tok.at),
            Kind::Quote | Kind::Number => ("LITERAL".into(), tok.at),
            _ => (format!("'{}'", tok.text), tok.at),
        };
        let expected = if end { ", expecting end of file" } else { "" };
        let message = self.diagnostic(
            at,
            &format!("syntax error, unexpected {name}{expected} (Unix shell quoting issues?)"),
        );
        format!("{message}\njq: 1 compile error")
    }
    fn diagnostic(&self, at: usize, message: &str) -> String {
        let source = self.lexer.source;
        let before = &source[..at];
        let line = 1 + before.bytes().filter(|b| *b == b'\n').count();
        let start = before.rfind('\n').map_or(0, |i| i + 1);
        let context = source[start..].split('\n').next().unwrap_or("");
        format!(
            "error: {message} at <top-level>, line {line}:\n{context}{}",
            " ".repeat(at - start)
        )
    }
    fn string(&mut self) -> Result<(), String> {
        self.take()?;
        loop {
            match self.current.kind {
                Kind::Text => {
                    self.take()?;
                }
                Kind::Interpolate => {
                    self.take()?;
                    self.expr(0, None)?;
                    if self.current.kind != Kind::EndInterpolation {
                        return Err(self.fail("expected 'interpolation-end'"));
                    }
                    self.take()?;
                }
                Kind::EndQuote => {
                    self.take()?;
                    return Ok(());
                }
                _ => return Err(self.lexer.unterminated()),
            }
        }
    }
    fn key(&mut self) -> Result<(), String> {
        if self.current.kind == Kind::Quote {
            self.string()
        } else {
            self.name("expected property name").map(|_| ())
        }
    }
    fn pattern(&mut self, names: &mut Vec<&'a str>, depth: usize) -> Result<(), String> {
        if depth >= 128 {
            return Err("maxAstDepth limit exceeded".into());
        }
        if self.accept("$")? {
            names.push(self.name("expected variable name")?);
            return Ok(());
        }
        let array = self.accept("[")?;
        if !array {
            self.expect("{")?;
        }
        loop {
            if array {
                self.pattern(names, depth + 1)?;
            } else if self.accept("$")? {
                names.push(self.name("expected variable name")?);
                if self.accept(":")? {
                    self.pattern(names, depth + 1)?;
                }
            } else {
                if self.accept("(")? {
                    self.expr(0, None)?;
                    self.expect(")")?;
                } else {
                    self.key()?;
                }
                self.expect(":")?;
                self.pattern(names, depth + 1)?;
            }
            if !self.accept(",")? {
                break;
            }
        }
        self.expect(if array { "]" } else { "}" })
    }
    fn definition(&mut self) -> Result<(Range<usize>, Vec<String>, Range<usize>), String> {
        let name_at = self.current.at;
        let function = self.name("expected function name")?;
        let mut formal = Vec::new();
        let sig_mark = self.signatures.len();
        let mark = self.variables.len();
        if self.accept("(")? {
            let mut params = Vec::new();
            loop {
                let value = self.accept("$")?;
                let name = self.name("expected unique parameter name")?;
                if params.contains(&name) {
                    return Err(self.fail("expected unique parameter name"));
                }
                params.push(name);
                formal.push(if value {
                    format!("${name}")
                } else {
                    name.to_owned()
                });
                if value {
                    self.variables.push(name);
                } else {
                    self.signatures.push((name, 0));
                }
                if !self.accept(";")? {
                    break;
                }
            }
            self.expect(")")?;
        }
        self.expect(":")?;
        let start = self.current.at;
        let signature = (function, formal.len());
        self.signatures.push(signature);
        let parent_errors = std::mem::take(&mut self.missing);
        self.expr(0, None)?;
        let errors = std::mem::replace(&mut self.missing, parent_errors);
        if !errors.is_empty() {
            self.definition_errors.push(errors);
        }
        self.signatures.truncate(sig_mark);
        self.signatures.push(signature);
        let body = start..self.current.at;
        self.expect(";")?;
        self.variables.truncate(mark);
        Ok((name_at..name_at + function.len(), formal, body))
    }
    fn expr(&mut self, min: u8, stop_at: Option<&str>) -> Result<Option<Token<'a>>, String> {
        if self.depth >= 128 {
            return Err("maxAstDepth limit exceeded".into());
        }
        self.depth += 1;
        if self.current.text == "def" {
            let mark = self.signatures.len();
            while self.accept("def")? {
                self.definition()?;
            }
            self.expr(0, stop_at)?;
            self.signatures.truncate(mark);
            self.depth -= 1;
            return Ok(None);
        }
        let mut constant = self.primary()?;
        loop {
            if stop_at == Some(self.current.text) {
                break;
            }
            if self.current.text == "as" && min <= 3 {
                self.take()?;
                let mut names = Vec::new();
                self.pattern(&mut names, 0)?;
                while self.accept("?//")? {
                    self.pattern(&mut names, 0)?;
                }
                self.expect("|")?;
                let mark = self.variables.len();
                self.variables.extend(names);
                self.expr(0, stop_at)?;
                self.variables.truncate(mark);
                constant = None;
                continue;
            }
            let Some(prec) = precedence(self.current.text, false) else {
                break;
            };
            if prec < min {
                break;
            }
            self.take()?;
            self.expr(prec + u8::from(prec != 4), stop_at)?;
            constant = None;
        }
        self.depth -= 1;
        Ok(constant)
    }
    fn primary(&mut self) -> Result<Option<Token<'a>>, String> {
        let tok = self.current;
        let mut constant = None;
        if tok.kind == Kind::Quote {
            self.string()?;
        } else {
            self.take()?;
            match tok.text {
                "@" => {
                    self.name("expected format name")?;
                    if self.current.kind == Kind::Quote {
                        self.string()?;
                    }
                }
                ".." => {}
                "label" => {
                    self.expect("$")?;
                    let name = self.name("expected label name")?;
                    self.expect("|")?;
                    self.labels.push(name);
                    self.expr(0, None)?;
                    self.labels.pop();
                }
                "break" => {
                    self.expect("$")?;
                    let name = self.name("expected label name")?;
                    if !self.labels.contains(&name) {
                        return Err(self.fail(&format!("undefined label ${name}")));
                    }
                }
                "try" => {
                    self.expr(11, None)?;
                    if self.accept("catch")? {
                        self.expr(11, None)?;
                    }
                }
                "reduce" | "foreach" => {
                    self.expr(3, Some("as"))?;
                    self.expect("as")?;
                    let mut names = Vec::new();
                    self.pattern(&mut names, 0)?;
                    self.expect("(")?;
                    self.expr(0, None)?;
                    self.expect(";")?;
                    let mark = self.variables.len();
                    self.variables.extend(names);
                    self.expr(0, None)?;
                    if tok.text == "foreach" && self.accept(";")? {
                        self.expr(0, None)?;
                    }
                    self.variables.truncate(mark);
                    self.expect(")")?;
                }
                "." => {
                    if (self.current.kind == Kind::Name && self.current.at == tok.at + 1)
                        || self.current.kind == Kind::Quote
                    {
                        self.key()?;
                    }
                }
                "(" => {
                    constant = self.expr(0, None)?;
                    self.expect(")")?;
                }
                "[" => {
                    if !self.accept("]")? {
                        self.expr(0, None)?;
                        self.expect("]")?;
                    }
                }
                "{" => {
                    while self.current.text != "}" {
                        if self.accept("(")? {
                            let start = self.current.at;
                            let key = self.expr(0, None)?;
                            let end = self.previous.at + self.previous.text.len();
                            self.expect(")")?;
                            if let Some(key) = key {
                                let value = match key.text {
                                    "null" => super::JVal::Null,
                                    "true" => super::JVal::Bool(true),
                                    "false" => super::JVal::Bool(false),
                                    _ => super::jq_number::literal(key.text)
                                        .ok_or_else(|| self.fail("invalid numeric literal"))?,
                                };
                                let source = self.lexer.source;
                                let line = source[..start].bytes().filter(|b| *b == b'\n').count() + 1;
                                let line_start = source[..start].rfind('\n').map_or(0, |i| i + 1);
                                let context = source[line_start..].split('\n').next().unwrap_or("");
                                let column = start - line_start + 1;
                                let width = source[start..end].split('\n').next().unwrap_or("").len();
                                return Err(format!(
                                    "error: Cannot use {} as object key at <top-level>, line {line}, column {column}:\n    {context}\n{}{}\njq: 1 compile error",
                                    super::jq_generator::describe(&value),
                                    " ".repeat(column + 3),
                                    "^".repeat(width),
                                ));
                            }
                            self.expect(":")?;
                            self.expr(0, Some(","))?;
                        } else if self.current.kind == Kind::Location {
                            let location = self.take()?;
                            self.location(location, true);
                        } else {
                            if self.accept("$")? {
                                self.variable()?;
                            } else {
                                self.key()?;
                            }
                            if self.accept(":")? {
                                self.expr(0, Some(","))?;
                            }
                        }
                        if !self.accept(",")? {
                            break;
                        }
                    }
                    self.expect("}")?;
                }
                "$" => self.variable()?,
                "$__loc__" => self.location(tok, false),
                "-" => {
                    self.expr(11, None)?;
                }
                "if" => {
                    loop {
                        self.expr(0, None)?;
                        self.expect("then")?;
                        self.expr(0, None)?;
                        if !self.accept("elif")? {
                            break;
                        }
                    }
                    if self.accept("else")? {
                        self.expr(0, None)?;
                    }
                    self.expect("end")?;
                }
                "true" | "false" | "null" => constant = Some(tok),
                _ if tok.kind == Kind::Name => {
                    let name = if self.accept("::")? {
                        Cow::Owned(format!(
                            "{}::{}",
                            tok.text,
                            self.name("expected namespace member")?
                        ))
                    } else {
                        Cow::Borrowed(tok.text)
                    };
                    self.reads_input |= name == "input" || name == "inputs";
                    let mark = self.missing.len();
                    let mut arity = 0;
                    if self.accept("(")? && !self.accept(")")? {
                        loop {
                            self.expr(0, None)?;
                            arity += 1;
                            if !self.accept(";")? {
                                break;
                            }
                        }
                        self.expect(")")?;
                    }
                    if !self.allow_unbound
                        && !builtin(&name, arity)
                        && !self.signatures.contains(&(name.as_ref(), arity))
                    {
                        // An unresolved outer call masks errors in its arguments.
                        self.missing.truncate(mark);
                        self.missing.push(Missing {
                            at: tok.at,
                            name,
                            arity,
                        });
                    }
                }
                _ if tok.kind == Kind::Number => constant = Some(tok),
                _ => return Err(self.syntax(tok, self.depth == 1)),
            }
        }
        loop {
            if self.accept("?")? {
                constant = None;
                continue;
            }
            if self.accept(".")? {
                constant = None;
                if self.current.text == "[" {
                    continue;
                }
                self.key()?;
                continue;
            }
            if self.accept("[")? {
                constant = None;
                if !self.accept("]")? {
                    if self.current.text != ":" {
                        self.expr(0, None)?;
                    }
                    if self.accept(":")? && self.current.text != "]" {
                        self.expr(0, None)?;
                    }
                    self.expect("]")?;
                }
                continue;
            }
            break;
        }
        Ok(constant)
    }
}

fn prepared_source<'a>(
    source: &'a str,
    range: Range<usize>,
    replacements: &[(Range<usize>, String)],
) -> Cow<'a, str> {
    let from = replacements.partition_point(|(r, _)| r.end <= range.start);
    let to = replacements.partition_point(|(r, _)| r.start < range.end);
    if from == to {
        return Cow::Borrowed(&source[range]);
    }
    let mut cleaned = String::with_capacity(range.len());
    let mut start = range.start;
    for (replaced, value) in &replacements[from..to] {
        cleaned.push_str(&source[start..replaced.start]);
        cleaned.push_str(value);
        start = replaced.end;
    }
    cleaned.push_str(&source[start..range.end]);
    Cow::Owned(cleaned)
}

fn parse<'a>(
    source: &'a str,
    start: usize,
    scope: &mut JqScope<'_>,
    module: bool,
) -> Result<Cow<'a, str>, String> {
    let mut lexer = Lexer::new(source);
    lexer.pos = start;
    let mut p = Parser::new(lexer, scope)?;
    let mut definitions = Vec::new();
    while p.accept("def")? {
        definitions.push(p.definition()?);
    }
    let start = p.current.at;
    if module {
        if p.current.kind != Kind::End {
            return Err(p.fail("module must contain only imports and definitions"));
        }
    } else {
        p.expr(0, None)?;
        if p.current.kind != Kind::End {
            return Err(p.syntax(p.current, true));
        }
    }
    let mut diagnostics = String::new();
    let mut count = 0;
    for call in p.definition_errors.iter().rev().flatten().chain(&p.missing) {
        if count != 0 {
            diagnostics.push_str("\njq: ");
        }
        diagnostics.push_str(&p.diagnostic(
            call.at,
            &format!("{}/{} is not defined", call.name, call.arity),
        ));
        if diagnostics.len() > crate::ShellLimits::default().max_output_bytes {
            return Err("maxOutputBytes limit exceeded".into());
        }
        count += 1;
    }
    if count != 0 {
        return Err(format!(
            "{diagnostics}\njq: {count} compile error{}",
            if count == 1 { "" } else { "s" }
        ));
    }
    scope.inputs.borrow_mut().reads_input |= p.reads_input;
    let mut replacements = p.replacements;
    replacements.extend(p.lexer.comments.into_iter().map(|range| (range, String::new())));
    replacements.sort_unstable_by_key(|(range, _)| range.start);
    for (name, params, range) in definitions {
        let body = prepared_source(source, range, &replacements);
        scope.define(&source[name], params, body.trim(), scope.clone(), true);
    }
    Ok(prepared_source(source, start..source.len(), &replacements))
}

pub(super) struct ProgramError(pub i32, pub String);

impl<T: Into<String>> From<T> for ProgramError {
    fn from(message: T) -> Self {
        Self(3, message.into())
    }
}

pub(super) fn read_program(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    remaining_source: usize,
) -> Result<String, ProgramError> {
    let read_error = |e| {
        ProgramError(
            2,
            super::super::coreutils::stream_file_error(e, "readStream", path),
        )
    };
    let mut next = crate::commands::coreutils::open_record_input(path, "/", fs, budget, false, 65536)
        .map_err(read_error)?;
    let memory = budget.limits.max_memory_bytes;
    let mut bytes = Vec::new();
    let mut chunk = Vec::new();
    loop {
        next(&mut chunk).map_err(read_error)?;
        if chunk.is_empty() {
            break;
        }
        if chunk.len() > remaining_source.saturating_sub(bytes.len()) {
            return Err(ProgramError(5, "maxSourceBytes limit exceeded".into()));
        }
        if chunk.len() > memory.saturating_sub(bytes.len()) {
            return Err(ProgramError(5, budget.record_exceeded(crate::ShellLimits::limit_error("maxMemoryBytes", memory))));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "program file is not valid UTF-8".into())
}

pub(super) struct Modules<'a> {
    dirs: &'a [String],
    cwd: &'a str,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    active: Vec<String>,
    remaining: usize,
}

struct ModuleImport {
    path: String,
    alias: Option<String>,
    data: bool,
    metadata: super::JVal,
}

fn module_metadata(lexer: &mut Lexer<'_>) -> Result<super::JVal, ProgramError> {
    // Metadata is a constant object. Reuse the JSON parser after quoting jq's
    // bare object keys; never execute filters while resolving module paths.
    let mut json = String::from("{");
    let mut depth = 1usize;
    let mut token = lexer.next()?;
    while depth != 0 {
        match token.kind {
            Kind::Quote => {
                let start = token.at;
                token = lexer.next()?;
                if token.kind == Kind::Text {
                    token = lexer.next()?;
                }
                if token.kind != Kind::EndQuote {
                    return Err("module metadata must be constant".into());
                }
                json.push_str(&lexer.source[start..lexer.pos]);
            }
            Kind::Name => {
                let name = token.text;
                token = lexer.next()?;
                if token.text == ":" {
                    json.push('"');
                    json.push_str(name);
                    json.push('"');
                } else {
                    json.push_str(name);
                }
                json.push(' ');
                continue;
            }
            Kind::Number | Kind::Symbol => {
                match token.text {
                    "{" | "[" => {
                        depth += 1;
                        if depth > 128 {
                            return Err("maxAstDepth limit exceeded".into());
                        }
                    }
                    "}" | "]" => depth -= 1,
                    _ => {}
                }
                json.push_str(token.text);
            }
            _ => return Err("module metadata must be constant".into()),
        }
        if token.text != "-" {
            json.push(' ');
        }
        if depth != 0 {
            token = lexer.next()?;
        }
    }
    super::jq_json::Parser::one(&json).map_err(|_| "module metadata must be constant".into())
}

fn module_header(lexer: &mut Lexer<'_>) -> Result<(super::JVal, Vec<ModuleImport>), ProgramError> {
    let mut token = lexer.next()?;
    let metadata = if token.text == "module" {
        if lexer.next()?.text != "{" {
            return Err("module metadata must be constant".into());
        }
        let value = module_metadata(lexer)?;
        if lexer.next()?.text != ";" {
            return Err("module directive requires ';'".into());
        }
        token = lexer.next()?;
        value
    } else {
        super::JVal::Object(Vec::new())
    };
    let mut imports = Vec::new();
    while token.kind == Kind::Name && matches!(token.text, "import" | "include") {
        let qualified = token.text == "import";
        if lexer.next()?.kind != Kind::Quote {
            return Err("module directive requires a string path".into());
        }
        let mut path = String::new();
        let mut segment = lexer.next()?;
        if segment.kind == Kind::Text {
            let mut chars = segment.text.chars();
            while let Some(c) = chars.next() {
                path.push(if c == '\\' {
                    super::json_escape(&mut chars).ok_or("invalid module path")?
                } else {
                    c
                });
            }
            segment = lexer.next()?;
        }
        if segment.kind != Kind::EndQuote {
            return Err("module directive requires a string path".into());
        }
        let mut data = false;
        let alias = if qualified {
            if lexer.next()?.text != "as" {
                return Err("import requires a namespace".into());
            }
            let mut name = lexer.next()?;
            if name.text == "$" {
                data = true;
                name = lexer.next()?;
            }
            if name.kind != Kind::Name {
                return Err("import requires a namespace".into());
            }
            Some(name.text.to_owned())
        } else {
            None
        };
        let mut delimiter = lexer.next()?;
        let metadata = if delimiter.text == "{" {
            let value = module_metadata(lexer)?;
            delimiter = lexer.next()?;
            value
        } else {
            super::JVal::Object(Vec::new())
        };
        if delimiter.text != ";" {
            return Err("module directive requires ';'".into());
        }
        imports.push(ModuleImport {
            path,
            alias,
            data,
            metadata,
        });
        token = lexer.next()?;
    }
    lexer.pos = token.at;
    Ok((metadata, imports))
}

impl<'a> Modules<'a> {
    pub(super) fn new(
        dirs: &'a [String],
        cwd: &'a str,
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
    ) -> Self {
        Self {
            dirs,
            cwd,
            fs,
            budget,
            active: Vec::new(),
            remaining: budget.limits.max_source_bytes,
        }
    }

    fn load(
        &self,
        path: &str,
        data: bool,
        search_dirs: &[String],
    ) -> Result<(String, String), ProgramError> {
        if path
            .split('/')
            .any(|p| p.is_empty() || matches!(p, "." | "..") || p.contains('\0'))
        {
            return Err("invalid module path".into());
        }
        if path
            .split('/')
            .zip(path.split('/').skip(1))
            .any(|(previous, current)| previous == current)
        {
            return Err(format!(
                "error: module names must not have equal consecutive components: {path}\n\njq: 1 compile error"
            )
            .into());
        }
        let filename = crate::vfs::shell_text(path);
        let extension = if data { "json" } else { "jq" };
        let basename = filename.rsplit('/').next().expect("nonempty module path");
        for candidate in search_dirs.iter().chain(self.dirs).flat_map(|dir| {
            [
                format!("{dir}/{filename}.{extension}"),
                format!("{dir}/{filename}/{basename}.{extension}"),
            ]
        }) {
            let full = resolve_posix_path(self.cwd, &candidate);
            if self.active.contains(&full) {
                return Err(format!("module dependency cycle: {path}").into());
            }
            match read_program(self.fs, self.budget, &full, self.remaining) {
                Ok(source) => return Ok((full, source)),
                Err(ProgramError(2, e)) if e.starts_with("ENOENT") || e.starts_with("ENOTDIR") => {
                    continue;
                }
                Err(e) => return Err(e),
            }
        }
        Err(format!("module not found: {path}").into())
    }

    pub(super) fn metadata(
        &mut self,
        name: &str,
        scope: &JqScope<'_>,
    ) -> Result<super::JVal, ProgramError> {
        use super::JVal;
        let (_, source) = self.load(name, false, &[])?;
        self.remaining -= source.len();
        let mut lexer = Lexer::new(&source);
        let (mut metadata, imports) = module_header(&mut lexer)?;
        let mut parser = Parser::new(lexer, scope)?;
        // jq parses a library for modulemeta without linking its dependencies.
        parser.allow_unbound = true;
        let mut defs = Vec::new();
        while parser.accept("def")? {
            let (name, params, _) = parser.definition()?;
            defs.push(JVal::Str(format!("{}/{}", &source[name], params.len())));
        }
        if parser.current.kind != Kind::End {
            return Err(parser
                .fail("module must contain only imports and definitions")
                .into());
        }
        let set = |object: &mut JVal, key: &str, value: JVal| {
            let JVal::Object(fields) = object else {
                unreachable!("metadata is an object")
            };
            if let Some((_, field)) = fields.iter_mut().find(|(name, _)| name == key) {
                *field = value;
            } else {
                fields.push((key.into(), value));
            }
        };
        let deps = imports
            .into_iter()
            .map(|import| {
                let mut value = import.metadata;
                if let Some(alias) = import.alias {
                    set(&mut value, "as", JVal::Str(alias));
                }
                set(&mut value, "is_data", JVal::Bool(import.data));
                set(&mut value, "relpath", JVal::Str(import.path));
                value
            })
            .collect();
        set(&mut metadata, "deps", JVal::Array(deps));
        set(&mut metadata, "defs", JVal::Array(defs));
        Ok(metadata)
    }

    pub(super) fn compile<'s>(
        &mut self,
        source: &'s str,
        scope: &mut JqScope<'_>,
    ) -> Result<Cow<'s, str>, ProgramError> {
        self.remaining = self
            .remaining
            .checked_sub(source.len())
            .ok_or("maxSourceBytes limit exceeded")?;
        if self.active.len() >= 128 {
            return Err("maxAstDepth limit exceeded".into());
        }
        let mut lexer = Lexer::new(source);
        let (_, imports) = module_header(&mut lexer)?;
        for ModuleImport {
            path,
            alias,
            data,
            metadata,
        } in imports
        {
            let mut search_dirs = Vec::new();
            if let super::JVal::Object(fields) = metadata {
                for (key, value) in fields {
                    if key != "search" {
                        continue;
                    }
                    let paths = match value {
                        super::JVal::Array(paths) => paths,
                        value => vec![value],
                    };
                    let origin = self
                        .active
                        .last()
                        .and_then(|path| path.rsplit_once('/'))
                        .map_or(
                            self.cwd,
                            |(parent, _)| if parent.is_empty() { "/" } else { parent },
                        );
                    for path in paths {
                        if let super::JVal::Str(path) = path {
                            search_dirs
                                .push(resolve_posix_path(origin, &crate::vfs::shell_text(&path)));
                        }
                    }
                }
            }
            let (full, contents) = self.load(&path, data, &search_dirs)?;
            if data {
                self.remaining -= contents.len();
                let mut input = super::jq_input::files(
                    Vec::new(),
                    super::jq_input::Source::Json(Some(&contents)),
                    self.cwd,
                    self.fs,
                    self.budget,
                    false,
                    true,
                    false,
                    false,
                    false,
                    false,
                );
                let value = input
                    .next()
                    .map_err(|(code, error)| ProgramError(code, error))?
                    .expect("slurp always yields one value");
                let alias = alias.expect("data import has a binding");
                scope
                    .bindings
                    .insert(format!("{alias}::{alias}"), value.clone());
                scope.bindings.insert(alias, value);
                continue;
            }
            self.active.push(full);
            let mut child = JqScope {
                functions: Default::default(),
                bindings: scope.bindings.clone(),
                ..scope.clone()
            };
            self.compile(&contents, &mut child)?;
            self.active.pop();
            for (name, overloads) in child.functions {
                let name = if let Some(a) = &alias {
                    format!("{a}::{name}")
                } else {
                    name
                };
                scope.functions.entry(name).or_default().extend(overloads);
            }
        }
        Ok(parse(source, lexer.pos, scope, !self.active.is_empty())?)
    }
}
