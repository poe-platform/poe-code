// Adapted from Google visualization datasource QueryParser.jj and Query.java,
// 5a303a08ab5409b75bd819eb05f893cfa0787c3d, Apache-2.0 (LICENSE.GoogleVisualization).
use super::{Kind, Value};
use crate::commands::coreutils::{civil_from_days, days_from_civil};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Node {
    Column(String),
    Literal(Value, Kind),
    Aggregate(&'static str, usize),
    Call(&'static str, Vec<usize>),
    Binary(&'static str, usize, usize),
}
impl Node {
    pub(super) fn children(&self) -> &[usize] {
        match self {
            Self::Aggregate(_, child) => std::slice::from_ref(child),
            Self::Call(_, children) => children,
            _ => &[],
        }
    }
}

#[derive(Default)]
pub(super) struct Query {
    pub nodes: Vec<Node>,
    pub aggregated: Vec<bool>,
    pub select: Option<Vec<usize>>,
    pub filter: Option<usize>,
    pub group: Vec<usize>,
    pub pivot: Vec<usize>,
    pub order: Vec<(usize, bool)>,
    pub skipping: usize,
    pub limit: Option<usize>,
    pub offset: usize,
    pub labels: Vec<(usize, String)>,
    pub formats: Vec<(usize, String)>,
    pub no_format: bool,
    pub no_values: bool,
}

#[derive(Debug, PartialEq)]
pub(super) enum Error {
    Invalid,
    Limit,
}
type Result<T> = std::result::Result<T, Error>;

pub(super) fn charge(work: &mut usize, amount: usize) -> Result<()> {
    *work = work.checked_sub(amount).ok_or(Error::Limit)?;
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Token<'a> {
    Word(&'a str),
    Quoted(&'a str),
    String(&'a str),
    Number(&'a str),
    Op(&'a str),
    End,
}
struct Parser<'a, 'b> {
    rest: &'a str,
    token: Token<'a>,
    work: &'b mut usize,
    query: Query,
    date1904: bool,
}
impl<'a> Parser<'a, '_> {
    fn advance(&mut self) -> Result<Token<'a>> {
        charge(self.work, 32)?;
        let previous = self.token;
        self.rest = self.rest.trim_ascii_start();
        self.token = if self.rest.is_empty() {
            Token::End
        } else {
            let source = self.rest;
            let first = source.as_bytes()[0];
            if matches!(first, b'\'' | b'"' | b'`') {
                let end = source[1..].find(first as char).ok_or(Error::Invalid)? + 1;
                self.rest = &source[end + 1..];
                if first == b'`' {
                    if end == 1 {
                        return Err(Error::Invalid);
                    }
                    Token::Quoted(&source[1..end])
                } else {
                    Token::String(&source[1..end])
                }
            } else if first.is_ascii_alphabetic() || first == b'_' {
                let end = source
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
                    .count();
                self.rest = &source[end..];
                Token::Word(&source[..end])
            } else if first.is_ascii_digit() || first == b'.' {
                let mut end = source.bytes().take_while(u8::is_ascii_digit).count();
                if source.as_bytes().get(end) == Some(&b'.') {
                    end += 1;
                    end += source[end..].bytes().take_while(u8::is_ascii_digit).count();
                }
                if &source[..end] == "." {
                    return Err(Error::Invalid);
                }
                self.rest = &source[end..];
                Token::Number(&source[..end])
            } else {
                let length = if ["<=", ">=", "!=", "<>"]
                    .iter()
                    .any(|s| source.starts_with(s))
                {
                    2
                } else {
                    1
                };
                if !b",()+-*/%=<>!".contains(&first) {
                    return Err(Error::Invalid);
                }
                self.rest = &source[length..];
                Token::Op(&source[..length])
            }
        };
        Ok(previous)
    }
    fn word(&mut self, word: &str) -> Result<bool> {
        if matches!(self.token, Token::Word(s) if s.eq_ignore_ascii_case(word)) {
            self.advance()?;
            Ok(true)
        } else {
            Ok(false)
        }
    }
    fn op(&mut self, op: &str) -> Result<bool> {
        if self.token == Token::Op(op) {
            self.advance()?;
            Ok(true)
        } else {
            Ok(false)
        }
    }
    fn require_op(&mut self, op: &str) -> Result<()> {
        if self.op(op)? {
            Ok(())
        } else {
            Err(Error::Invalid)
        }
    }
    fn require_word(&mut self, word: &str) -> Result<()> {
        if self.word(word)? {
            Ok(())
        } else {
            Err(Error::Invalid)
        }
    }
    fn string(&mut self) -> Result<String> {
        let Token::String(s) = self.advance()? else {
            return Err(Error::Invalid);
        };
        charge(self.work, s.len())?;
        Ok(s.into())
    }
    fn integer(&mut self) -> Result<usize> {
        let Token::Number(s) = self.advance()? else {
            return Err(Error::Invalid);
        };
        let value = s.parse::<u32>().map_err(|_| Error::Invalid)?;
        if value > i32::MAX as u32 {
            return Err(Error::Invalid);
        }
        Ok(value as usize)
    }
    fn node(&mut self, node: Node) -> Result<usize> {
        let weight = match &node {
            Node::Column(s) | Node::Literal(Value::Text(s), _) => s.len().saturating_add(64),
            Node::Call(_, args) => args.len().saturating_mul(8).saturating_add(64),
            _ => 64,
        };
        charge(
            self.work,
            weight.saturating_mul(self.query.nodes.len().saturating_add(1)),
        )?;
        if let Some(id) = self.query.nodes.iter().position(|n| n == &node) {
            return Ok(id);
        }
        if self.query.nodes.len() >= 4096 {
            return Err(Error::Limit);
        }
        let aggregate = match &node {
            Node::Aggregate(..) => true,
            Node::Binary(_, a, b) => self.query.aggregated[*a] || self.query.aggregated[*b],
            _ => node.children().iter().any(|id| self.query.aggregated[*id]),
        };
        let id = self.query.nodes.len();
        self.query.nodes.push(node);
        self.query.aggregated.push(aggregate);
        Ok(id)
    }
    fn expression(&mut self, minimum: u8, depth: usize, logical: bool) -> Result<usize> {
        if depth > 64 {
            return Err(Error::Limit);
        }
        let mut left = self.operand(depth, logical)?;
        loop {
            let op = match self.token {
                Token::Word(s) if logical && s.eq_ignore_ascii_case("or") => ("or", 1),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("and") => ("and", 2),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("is") => ("is", 3),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("contains") => ("contains", 3),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("starts") => ("starts", 3),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("ends") => ("ends", 3),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("matches") => ("matches", 3),
                Token::Word(s) if logical && s.eq_ignore_ascii_case("like") => ("like", 3),
                Token::Op("=") if logical => ("=", 3),
                Token::Op("!=" | "<>") if logical => ("!=", 3),
                Token::Op("<") if logical => ("<", 3),
                Token::Op(">") if logical => (">", 3),
                Token::Op("<=") if logical => ("<=", 3),
                Token::Op(">=") if logical => (">=", 3),
                Token::Op("+") => ("+", 4),
                Token::Op("-") => ("-", 4),
                Token::Op("*") => ("*", 5),
                Token::Op("/") => ("/", 5),
                Token::Op("%") => ("%", 5),
                _ => break,
            };
            if op.1 < minimum {
                break;
            }
            self.advance()?;
            if op.0 == "is" {
                let not = self.word("not")?;
                self.require_word("null")?;
                left = self.node(Node::Call(
                    if not { "is not null" } else { "is null" },
                    vec![left],
                ))?;
                continue;
            }
            if matches!(op.0, "starts" | "ends") {
                self.require_word("with")?;
            }
            let right = self.expression(op.1 + 1, depth + 1, logical)?;
            left = self.node(Node::Binary(op.0, left, right))?;
        }
        Ok(left)
    }
    fn operand(&mut self, depth: usize, logical: bool) -> Result<usize> {
        if logical && self.word("not")? {
            let child = self.expression(3, depth + 1, true)?;
            return self.node(Node::Call("not", vec![child]));
        }
        if self.op("(")? {
            let node = self.expression(0, depth + 1, logical)?;
            self.require_op(")")?;
            return Ok(node);
        }
        let negative = self.op("-")?;
        let signed = negative || self.op("+")?;
        if let Token::Number(s) = self.token {
            let n = s.parse::<f64>().map_err(|_| Error::Invalid)? * if negative { -1. } else { 1. };
            if !n.is_finite() {
                return Err(Error::Invalid);
            }
            self.advance()?;
            return self.node(Node::Literal(Value::Number(n), Kind::Number));
        }
        if signed {
            return Err(Error::Invalid);
        }
        if let Token::String(s) = self.token {
            self.advance()?;
            return self.node(Node::Literal(Value::Text(s.into()), Kind::Text));
        }
        let token = self.advance()?;
        let (name, quoted) = match token {
            Token::Word(name) => (name, false),
            Token::Quoted(name) => (name, true),
            _ => return Err(Error::Invalid),
        };
        if !quoted {
            let lower = name.to_ascii_lowercase();
            if matches!(lower.as_str(), "true" | "false") {
                return self.node(Node::Literal(Value::Bool(lower == "true"), Kind::Bool));
            }
            if matches!(
                lower.as_str(),
                "date" | "timeofday" | "datetime" | "timestamp"
            ) {
                let text = self.string()?;
                let kind = match lower.as_str() {
                    "date" => Kind::Date,
                    "timeofday" => Kind::Time,
                    _ => Kind::DateTime,
                };
                let value = temporal(&text, kind, self.date1904).ok_or(Error::Invalid)?;
                return self.node(Node::Literal(Value::Number(value), kind));
            }
            if self.op("(")? {
                let function: &'static str = match lower.as_str() {
                    "min" => "min",
                    "max" => "max",
                    "avg" => "avg",
                    "count" => "count",
                    "sum" => "sum",
                    "year" => "year",
                    "month" => "month",
                    "day" => "day",
                    "hour" => "hour",
                    "minute" => "minute",
                    "second" => "second",
                    "millisecond" => "millisecond",
                    "now" => "now",
                    "datediff" => "datediff",
                    "lower" => "lower",
                    "upper" => "upper",
                    "quarter" => "quarter",
                    "dayofweek" => "dayofweek",
                    "todate" => "todate",
                    _ => return Err(Error::Invalid),
                };
                let mut args = Vec::new();
                if !self.op(")")? {
                    loop {
                        charge(self.work, 8)?;
                        args.push(self.expression(0, depth + 1, false)?);
                        if !self.op(",")? {
                            self.require_op(")")?;
                            break;
                        }
                    }
                }
                let count = match function {
                    "now" => 0,
                    "datediff" => 2,
                    _ => 1,
                };
                if args.len() != count {
                    return Err(Error::Invalid);
                }
                return self.node(
                    if matches!(function, "min" | "max" | "avg" | "sum" | "count") {
                        if !matches!(self.query.nodes[args[0]], Node::Column(_)) {
                            return Err(Error::Invalid);
                        }
                        Node::Aggregate(function, args[0])
                    } else {
                        Node::Call(function, args)
                    },
                );
            }
            if matches!(
                lower.as_str(),
                "select"
                    | "where"
                    | "group"
                    | "pivot"
                    | "order"
                    | "by"
                    | "skipping"
                    | "limit"
                    | "offset"
                    | "label"
                    | "format"
                    | "options"
                    | "asc"
                    | "desc"
                    | "and"
                    | "or"
                    | "not"
            ) {
                return Err(Error::Invalid);
            }
        }
        self.node(Node::Column(name.into()))
    }
    fn list(&mut self) -> Result<Vec<usize>> {
        let mut values = Vec::new();
        loop {
            let id = self.expression(0, 0, false)?;
            if values.contains(&id) {
                return Err(Error::Invalid);
            }
            charge(self.work, 8)?;
            values.push(id);
            if !self.op(",")? {
                break;
            }
        }
        Ok(values)
    }
    fn annotations(&mut self) -> Result<Vec<(usize, String)>> {
        let mut result = Vec::new();
        loop {
            let id = self.expression(0, 0, false)?;
            if result.iter().any(|(existing, _)| *existing == id) {
                return Err(Error::Invalid);
            }
            result.push((id, self.string()?));
            if !self.op(",")? {
                break;
            }
        }
        Ok(result)
    }
    fn parse(mut self) -> Result<Query> {
        self.advance()?;
        if self.word("select")? && !self.op("*")? {
            self.query.select = Some(self.list()?);
        }
        if self.word("where")? {
            self.query.filter = Some(self.expression(0, 0, true)?);
        }
        if self.word("group")? {
            self.require_word("by")?;
            self.query.group = self.list()?;
        }
        if self.word("pivot")? {
            self.query.pivot = self.list()?;
        }
        if self.word("order")? {
            self.require_word("by")?;
            loop {
                let id = self.expression(0, 0, false)?;
                let descending = self.word("desc")?;
                if !descending {
                    self.word("asc")?;
                }
                if self.query.order.iter().any(|(previous, _)| *previous == id) {
                    return Err(Error::Invalid);
                }
                self.query.order.push((id, descending));
                if !self.op(",")? {
                    break;
                }
            }
        }
        if self.word("skipping")? {
            self.query.skipping = self.integer()?;
        }
        if self.word("limit")? {
            self.query.limit = Some(self.integer()?);
        }
        if self.word("offset")? {
            self.query.offset = self.integer()?;
        }
        if self.word("label")? {
            self.query.labels = self.annotations()?;
        }
        if self.word("format")? {
            self.query.formats = self.annotations()?;
        }
        if self.word("options")? {
            let mut count = 0;
            loop {
                if self.word("no_format")? {
                    self.query.no_format = true;
                } else if self.word("no_values")? {
                    self.query.no_values = true;
                } else {
                    break;
                }
                count += 1;
            }
            if count == 0 {
                return Err(Error::Invalid);
            }
        }
        if self.token != Token::End {
            return Err(Error::Invalid);
        }
        self.query.validate(self.work)?;
        Ok(self.query)
    }
}
impl Query {
    fn valid_grouped(
        &self,
        id: usize,
        allowed: &[usize],
        aggregate: bool,
        work: &mut usize,
    ) -> Result<bool> {
        let mut pending = vec![id];
        while let Some(id) = pending.pop() {
            charge(work, 64)?;
            if allowed.contains(&id) {
                continue;
            }
            match &self.nodes[id] {
                Node::Column(_) => return Ok(false),
                Node::Aggregate(..) if aggregate => {}
                Node::Aggregate(..) => return Ok(false),
                Node::Binary(_, a, b) => pending.extend([*a, *b]),
                node => pending.extend(node.children()),
            }
        }
        Ok(true)
    }
    fn validate(&self, work: &mut usize) -> Result<()> {
        // The source grammar separates predicates from column expressions. Keep
        // that distinction even though both share the same flat arena here.
        charge(work, self.nodes.len())?;
        let mut predicates: Vec<bool> = Vec::with_capacity(self.nodes.len());
        for node in &self.nodes {
            let predicate = match node {
                Node::Binary("and" | "or", a, b) => {
                    if !predicates[*a] || !predicates[*b] {
                        return Err(Error::Invalid);
                    }
                    true
                }
                Node::Binary(op, a, b) => {
                    if predicates[*a] || predicates[*b] {
                        return Err(Error::Invalid);
                    }
                    !matches!(*op, "+" | "-" | "*" | "/" | "%")
                }
                Node::Call("not", args) => {
                    if !predicates[args[0]] {
                        return Err(Error::Invalid);
                    }
                    true
                }
                Node::Call(name, args) => {
                    if args.iter().any(|id| predicates[*id]) {
                        return Err(Error::Invalid);
                    }
                    matches!(*name, "is null" | "is not null")
                }
                _ => false,
            };
            predicates.push(predicate);
        }
        if self.filter.is_some_and(|id| !predicates[id]) {
            return Err(Error::Invalid);
        }
        if self
            .group
            .iter()
            .chain(&self.pivot)
            .chain(self.filter.iter())
            .any(|i| self.aggregated[*i])
        {
            return Err(Error::Invalid);
        }
        let selected = self.select.as_deref().unwrap_or_default();
        let aggregated = selected.iter().any(|i| self.aggregated[*i]);
        if !aggregated && (!self.group.is_empty() || !self.pivot.is_empty()) {
            return Err(Error::Invalid);
        }
        for &id in selected {
            if aggregated && !self.valid_grouped(id, &self.group, true, work)? {
                return Err(Error::Invalid);
            }
        }
        for (id, _) in &self.order {
            if !self.pivot.is_empty() && self.aggregated[*id] {
                return Err(Error::Invalid);
            }
            if aggregated && !self.valid_grouped(*id, selected, false, work)? {
                return Err(Error::Invalid);
            }
        }
        for (id, _) in self.labels.iter().chain(&self.formats) {
            if self.select.is_some() && !selected.contains(id) {
                return Err(Error::Invalid);
            }
        }
        if self.group.iter().any(|id| self.pivot.contains(id)) {
            return Err(Error::Invalid);
        }
        for node in &self.nodes {
            if let Node::Aggregate(_, id) = node {
                if self.group.contains(id) || self.pivot.contains(id) {
                    return Err(Error::Invalid);
                }
            }
        }
        Ok(())
    }
}

pub(super) fn parse(source: &str, date1904: bool, work: &mut usize) -> Result<Query> {
    charge(work, source.len().saturating_mul(4))?;
    Parser {
        rest: source,
        token: Token::End,
        work,
        query: Query::default(),
        date1904,
    }
    .parse()
}

fn temporal(text: &str, kind: Kind, date1904: bool) -> Option<f64> {
    let mut result = 0.;
    let mut time = text;
    if kind != Kind::Time {
        let date = text.get(..10)?;
        let mut parts = date.split('-');
        let year = parts.next()?.parse::<i64>().ok()?;
        let month = parts.next()?.parse::<i64>().ok()?;
        let day = parts.next()?.parse::<i64>().ok()?;
        if parts.next().is_some() || !(1..=9999).contains(&year) {
            return None;
        }
        let days = days_from_civil(year, month, day);
        if civil_from_days(days) != (year, month as u32, day as u32) {
            return None;
        }
        result = (days
            - days_from_civil(
                if date1904 { 1904 } else { 1899 },
                if date1904 { 1 } else { 12 },
                if date1904 { 1 } else { 31 },
            )) as f64;
        if !date1904 && days >= days_from_civil(1900, 3, 1) {
            result += 1.;
        }
        if kind == Kind::Date {
            return (text.len() == 10).then_some(result);
        }
        time = text.get(10..)?.strip_prefix(' ')?;
    }
    let mut parts = time.split(':');
    let hour = parts.next()?.parse::<u32>().ok()?;
    let minute = parts.next()?.parse::<u32>().ok()?;
    let second = parts.next()?.parse::<f64>().ok()?;
    if parts.next().is_some() || hour >= 24 || minute >= 60 || !(0. ..60.).contains(&second) {
        return None;
    }
    Some(result + (hour as f64 * 3600. + minute as f64 * 60. + second) / 86400.)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::structured::{JVal, parse_json_stream};
    #[test]
    fn query_predicates_require_comparisons_and_signs_require_numbers() {
        for text in [
            "where A",
            "where true",
            "where not A",
            "where A = 1 or B",
            "where A = 1 = true",
            "where (A = 1) + 1 = 2",
            "where A is null is null",
            "select +A",
            "select +'text'",
        ] {
            assert_eq!(
                parse(text, false, &mut 64_000_000).err(),
                Some(Error::Invalid),
                "{text}"
            );
        }
        for text in [
            "select +1",
            "select -.3",
            "where not (A = 1)",
            "where A = true",
        ] {
            assert!(parse(text, false, &mut 64_000_000).is_ok(), "{text}");
        }
    }

    #[test]
    fn google_original_arithmetic_precedence_and_quoted_column_identity() {
        let query = parse(
            "SELECT ((c1+c2)/c3*c4)-(c5/c6+year(c7))",
            false,
            &mut 64_000_000,
        )
        .unwrap();
        let root = query.select.as_ref().unwrap()[0];
        let Node::Binary("-", left, right) = query.nodes[root] else {
            panic!()
        };
        let Node::Binary("*", quotient, c4) = query.nodes[left] else {
            panic!()
        };
        let Node::Binary("/", sum, c3) = query.nodes[quotient] else {
            panic!()
        };
        let Node::Binary("+", c1, c2) = query.nodes[sum] else {
            panic!()
        };
        for (id, name) in [(c1, "c1"), (c2, "c2"), (c3, "c3"), (c4, "c4")] {
            assert_eq!(query.nodes[id], Node::Column(name.into()));
        }
        let Node::Binary("+", quotient, year) = query.nodes[right] else {
            panic!()
        };
        assert!(matches!(query.nodes[quotient], Node::Binary("/", ..)));
        assert!(matches!(&query.nodes[year], Node::Call("year", args) if args.len() == 1));
        let query = parse("WHERE false <> `false`", false, &mut 64_000_000).unwrap();
        let Node::Binary("!=", a, b) = query.nodes[query.filter.unwrap()] else {
            panic!()
        };
        assert_eq!(
            query.nodes[a],
            Node::Literal(Value::Bool(false), Kind::Bool)
        );
        assert_eq!(query.nodes[b], Node::Column("false".into()));
    }

    #[test]
    fn query_limits_nested_syntax_without_recursive_ast_destruction() {
        let query = format!("select {}1{}", "(".repeat(1000), ")".repeat(1000));
        assert_eq!(
            parse(&query, false, &mut 64_000_000).err(),
            Some(Error::Limit)
        );
        let query = format!("select {}1", "1+".repeat(6000));
        assert_eq!(
            parse(&query, false, &mut 64_000_000).err(),
            Some(Error::Limit)
        );
        assert_eq!(parse("select A", false, &mut 16).err(), Some(Error::Limit));
    }

    #[test]
    fn google_original_query_builder_acceptance_cases() {
        let values = parse_json_stream(include_str!(
            "../../../tests/fixtures/google-query-parser.json"
        ))
        .unwrap();
        let JVal::Array(cases) = &values[0] else {
            panic!()
        };
        for case in cases {
            let JVal::Object(fields) = case else { panic!() };
            let get = |name: &str| {
                fields
                    .iter()
                    .find(|(key, _)| key == name)
                    .unwrap()
                    .1
                    .clone()
            };
            let (JVal::Str(name), JVal::Str(query), JVal::Bool(valid)) =
                (get("test"), get("query"), get("valid"))
            else {
                panic!()
            };
            assert_eq!(
                parse(&query, false, &mut 64_000_000).is_ok(),
                valid,
                "{name}: {query}"
            );
        }
    }
}
