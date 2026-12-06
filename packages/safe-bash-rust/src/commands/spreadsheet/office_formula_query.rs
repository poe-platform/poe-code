// Google Visualization query language, ported from google-visualization-java
// 5a303a08ab5409b75bd819eb05f893cfa0787c3d (Apache-2.0; LICENSE.GoogleVisualization).
// Parsing, type inference and execution stay in the bounded Rust engine.
use super::{Calculation, Coord, Expr, FormatKind, Value, strings, summation};
use crate::commands::coreutils::{civil_from_days, days_from_civil};
use crate::commands::search::ZeroRegex;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
#[path = "office_query_numbers.rs"]
mod numeric;
#[path = "office_query_parser.rs"]
mod parser;
use parser::{Error, Node, Query, charge};
type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Null,
    Number,
    Text,
    Bool,
    Date,
    Time,
    DateTime,
}
impl Kind {
    fn value(value: &Value) -> Self {
        match value {
            Value::Number(_) => Self::Number,
            Value::Bool(_) => Self::Bool,
            Value::Text(s) | Value::UninternedText(s) if !s.is_empty() => Self::Text,
            _ => Self::Null,
        }
    }
}
fn copy(value: &Value, work: &mut usize) -> Result<Value> {
    charge(
        work,
        std::mem::size_of::<Value>()
            + match value {
                Value::Text(s) | Value::UninternedText(s) => s.len(),
                _ => 0,
            },
    )?;
    Ok(value.clone())
}
fn compare(a: &Value, b: &Value) -> Ordering {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.partial_cmp(b).unwrap_or(Ordering::Equal),
        (Value::Bool(a), Value::Bool(b)) => a.cmp(b),
        (Value::Text(a) | Value::UninternedText(a), Value::Text(b) | Value::UninternedText(b)) => {
            a.encode_utf16().cmp(b.encode_utf16())
        }
        _ => Kind::value(a).cmp(&Kind::value(b)),
    }
}
fn column_index(name: &str, first_column: Option<usize>) -> Option<usize> {
    if let Some(number) = name.strip_prefix("Col") {
        number.parse::<usize>().ok()?.checked_sub(1)
    } else {
        let first = first_column?;
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_uppercase()) {
            return None;
        }
        name.bytes()
            .try_fold(0usize, |n, b| {
                n.checked_mul(26)?.checked_add((b - b'A' + 1) as usize)
            })?
            .checked_sub(first + 1)
    }
}
#[derive(Clone)]
struct Key(Vec<Value>);
impl Key {
    fn copy(&self, work: &mut usize) -> Result<Self> {
        self.0
            .iter()
            .map(|v| copy(v, work))
            .collect::<Result<Vec<_>>>()
            .map(Self)
    }
    fn comparison_work(&self) -> usize {
        self.0
            .iter()
            .map(|value| match value {
                Value::Text(s) | Value::UninternedText(s) => s.len().saturating_add(1),
                _ => 1,
            })
            .fold(1usize, usize::saturating_add)
    }
}
impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for Key {}
impl PartialOrd for Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Key {
    fn cmp(&self, other: &Self) -> Ordering {
        self.0
            .iter()
            .zip(&other.0)
            .map(|(a, b)| compare(a, b))
            .find(|o| *o != Ordering::Equal)
            .unwrap_or_else(|| self.0.len().cmp(&other.0.len()))
    }
}
fn key(values: &[Value], ids: &[usize], work: &mut usize) -> Result<Key> {
    ids.iter()
        .map(|i| copy(&values[*i], work))
        .collect::<Result<Vec<_>>>()
        .map(Key)
}
#[derive(Default)]
struct Aggregate {
    count: usize,
    sum: summation::Sum,
    extreme: Option<Value>,
}
struct Group {
    source: usize,
    values: BTreeMap<Key, Vec<Aggregate>>,
}
struct Evaluator<'a> {
    query: &'a Query,
    bindings: Vec<Option<usize>>,
    kinds: Vec<Kind>,
    date1904: bool,
    now_ms: f64,
    work: &'a mut usize,
    regexes: BTreeMap<(String, bool), Option<ZeroRegex>>,
}
impl<'a> Evaluator<'a> {
    fn new(
        query: &'a Query,
        columns: &[Kind],
        first_column: Option<usize>,
        date1904: bool,
        now_ms: f64,
        work: &'a mut usize,
    ) -> Result<Self> {
        charge(work, query.nodes.len().saturating_mul(64))?;
        let mut bindings = Vec::new();
        let mut kinds = Vec::new();
        for node in &query.nodes {
            let mut binding = None;
            let kind = match node {
                Node::Column(name) => {
                    let index = column_index(name, first_column);
                    let index = index.filter(|i| *i < columns.len()).ok_or(Error::Invalid)?;
                    binding = Some(index);
                    columns[index]
                }
                Node::Literal(_, kind) => *kind,
                Node::Aggregate(name, id) => {
                    if matches!(*name, "sum" | "avg") && kinds[*id] != Kind::Number {
                        return Err(Error::Invalid);
                    }
                    if *name == "count" {
                        Kind::Number
                    } else {
                        kinds[*id]
                    }
                }
                Node::Binary(op, a, b) => {
                    if matches!(*op, "+" | "-" | "*" | "/" | "%") {
                        if kinds[*a] != Kind::Number || kinds[*b] != Kind::Number {
                            return Err(Error::Invalid);
                        }
                        Kind::Number
                    } else {
                        if matches!(*op, "and" | "or")
                            && (kinds[*a] != Kind::Bool || kinds[*b] != Kind::Bool)
                        {
                            return Err(Error::Invalid);
                        }
                        Kind::Bool
                    }
                }
                Node::Call(name, args) => {
                    let valid = match *name {
                        "is null" | "is not null" | "now" => true,
                        "not" => kinds[args[0]] == Kind::Bool,
                        "lower" | "upper" => kinds[args[0]] == Kind::Text,
                        "datediff" => args
                            .iter()
                            .all(|id| matches!(kinds[*id], Kind::Date | Kind::DateTime)),
                        "todate" => {
                            matches!(kinds[args[0]], Kind::Number | Kind::Date | Kind::DateTime)
                        }
                        "hour" | "minute" | "second" | "millisecond" => {
                            matches!(kinds[args[0]], Kind::Time | Kind::DateTime)
                        }
                        _ => matches!(kinds[args[0]], Kind::Date | Kind::DateTime),
                    };
                    if !valid {
                        return Err(Error::Invalid);
                    }
                    match *name {
                        "not" | "is null" | "is not null" => Kind::Bool,
                        "lower" | "upper" => Kind::Text,
                        "todate" => Kind::Date,
                        "now" => Kind::DateTime,
                        _ => Kind::Number,
                    }
                }
            };
            bindings.push(binding);
            kinds.push(kind);
        }
        if query.filter.is_some_and(|id| kinds[id] != Kind::Bool) {
            return Err(Error::Invalid);
        }
        Ok(Self {
            query,
            bindings,
            kinds,
            date1904,
            now_ms,
            work,
            regexes: BTreeMap::new(),
        })
    }
    fn values(&mut self, row: &[Value], aggregates: &BTreeMap<usize, Value>) -> Result<Vec<Value>> {
        charge(
            self.work,
            self.query
                .nodes
                .len()
                .saturating_mul(std::mem::size_of::<Value>()),
        )?;
        let mut values = Vec::new();
        for (id, node) in self.query.nodes.iter().enumerate() {
            let value = match node {
                Node::Column(_) => copy(&row[self.bindings[id].ok_or(Error::Invalid)?], self.work)?,
                Node::Literal(value, _) => copy(value, self.work)?,
                Node::Aggregate(..) => match aggregates.get(&id) {
                    Some(v) => copy(v, self.work)?,
                    None => Value::Empty,
                },
                Node::Binary(op, a, b) => self.binary(
                    op,
                    &values[*a],
                    &values[*b],
                    self.kinds[*a] == self.kinds[*b],
                )?,
                Node::Call(name, args) => self.scalar(name, args, &values)?,
            };
            values.push(value);
        }
        Ok(values)
    }
    fn binary(&mut self, op: &str, a: &Value, b: &Value, same_type: bool) -> Result<Value> {
        let null = matches!(a, Value::Empty) | matches!(b, Value::Empty);
        if matches!(op, "and" | "or") {
            let a = matches!(a, Value::Bool(true));
            let b = matches!(b, Value::Bool(true));
            return Ok(Value::Bool(if op == "and" { a && b } else { a || b }));
        }
        if matches!(op, "+" | "-" | "*" | "/" | "%") {
            if null {
                return Ok(Value::Empty);
            }
            let (Value::Number(a), Value::Number(b)) = (a, b) else {
                return Err(Error::Invalid);
            };
            let value = match op {
                "+" => a + b,
                "-" => a - b,
                "*" => a * b,
                "/" => a / b,
                _ => a % b,
            };
            return Ok(if value.is_finite() {
                Value::Number(value)
            } else {
                Value::Empty
            });
        }
        if null {
            return Ok(Value::Bool(false));
        }
        if matches!(op, "=" | "!=" | "<" | ">" | "<=" | ">=") {
            if !same_type {
                return Ok(Value::Bool(false));
            }
            charge(
                self.work,
                strings::string(a).len() + strings::string(b).len() + 1,
            )?;
            let order = compare(a, b);
            return Ok(Value::Bool(match op {
                "=" => order == Ordering::Equal,
                "!=" => order != Ordering::Equal,
                "<" => order == Ordering::Less,
                ">" => order == Ordering::Greater,
                "<=" => order != Ordering::Greater,
                _ => order != Ordering::Less,
            }));
        }
        let a = query_string(a);
        let b = query_string(b);
        charge(
            self.work,
            a.len()
                .saturating_add(1)
                .saturating_mul(b.len().saturating_add(1)),
        )?;
        let result = match op {
            "contains" => a.contains(&b),
            "starts" => a.starts_with(&b),
            "ends" => a.ends_with(&b),
            "matches" | "like" => {
                let key = (b.clone(), op == "like");
                if !self.regexes.contains_key(&key) {
                    let pattern = if op == "like" {
                        let mut pattern = String::new();
                        for c in b.chars() {
                            match c {
                                '%' => pattern.push_str(".*"),
                                '_' => pattern.push('.'),
                                c => {
                                    if "\\.^$|?*+()[]{}".contains(c) {
                                        pattern.push('\\');
                                    }
                                    pattern.push(c);
                                }
                            }
                        }
                        pattern
                    } else {
                        b
                    };
                    charge(self.work, pattern.len().saturating_mul(4) + 128)?;
                    let regex =
                        ZeroRegex::office(&pattern, false, self.work).ok_or(Error::Limit)?;
                    self.regexes.insert(key.clone(), regex);
                }
                match self.regexes.get(&key).and_then(Option::as_ref) {
                    Some(regex) => regex
                        .office_match(&a, true, false, self.work)
                        .ok_or(Error::Limit)?,
                    None => false,
                }
            }
            _ => return Err(Error::Invalid),
        };
        Ok(Value::Bool(result))
    }
    fn scalar(&mut self, name: &str, args: &[usize], values: &[Value]) -> Result<Value> {
        let value = args.first().map(|id| &values[*id]);
        if matches!(name, "is null" | "is not null") {
            return Ok(Value::Bool(
                matches!(value, Some(Value::Empty)) == (name == "is null"),
            ));
        }
        if name == "not" {
            return Ok(Value::Bool(!matches!(value, Some(Value::Bool(true)))));
        }
        if name == "now" {
            return Ok(super::clock::serial(self.now_ms, self.date1904)
                .map_or(Value::Empty, Value::Number));
        }
        if args.iter().any(|id| matches!(values[*id], Value::Empty)) {
            return Ok(Value::Empty);
        }
        if matches!(name, "upper" | "lower") {
            let Some(Value::Text(s) | Value::UninternedText(s)) = value else {
                return Err(Error::Invalid);
            };
            charge(self.work, s.len().saturating_mul(4))?;
            return Ok(Value::Text(if name == "upper" {
                s.to_uppercase()
            } else {
                s.to_lowercase()
            }));
        }
        let Some(Value::Number(n)) = value else {
            return Err(Error::Invalid);
        };
        if name == "todate" {
            let n = if self.kinds[args[0]] == Kind::Number {
                let days = (n / 86400000.).floor();
                let offset = days_from_civil(
                    if self.date1904 { 1904 } else { 1899 },
                    if self.date1904 { 1 } else { 12 },
                    if self.date1904 { 1 } else { 31 },
                );
                days - offset as f64
                    + f64::from(!self.date1904 && days >= days_from_civil(1900, 3, 1) as f64)
            } else {
                n.floor()
            };
            return Ok(if unix_day(n, self.date1904).is_some() {
                Value::Number(n)
            } else {
                Value::Empty
            });
        }
        if name == "datediff" {
            let Value::Number(other) = values[args[1]] else {
                return Err(Error::Invalid);
            };
            return Ok(
                match (unix_day(*n, self.date1904), unix_day(other, self.date1904)) {
                    (Some(a), Some(b)) => Value::Number((a - b) as f64),
                    _ => Value::Empty,
                },
            );
        }
        let Some(day) = unix_day(*n, self.date1904) else {
            return Ok(Value::Empty);
        };
        let (year, month, date) = civil_from_days(day);
        let millis = (n.rem_euclid(1.) * 86400000.).round() as u64 % 86400000;
        let result = match name {
            "year" => year as f64,
            "month" => (month - 1) as f64,
            "day" => date as f64,
            "quarter" => ((month - 1) / 3 + 1) as f64,
            "dayofweek" => (day + 4).rem_euclid(7) as f64 + 1.,
            "hour" => (millis / 3600000) as f64,
            "minute" => (millis / 60000 % 60) as f64,
            "second" => (millis / 1000 % 60) as f64,
            "millisecond" => (millis % 1000) as f64,
            _ => return Err(Error::Invalid),
        };
        Ok(Value::Number(result))
    }
    fn labels(&mut self, headers: &[String]) -> Result<Vec<String>> {
        let mut labels: Vec<String> = Vec::new();
        for (id, node) in self.query.nodes.iter().enumerate() {
            let length = match node {
                Node::Column(_) => headers[self.bindings[id].ok_or(Error::Invalid)?].len(),
                Node::Literal(Value::Text(s) | Value::UninternedText(s), _) => s.len(),
                Node::Literal(..) => 32,
                Node::Aggregate(name, child) => name
                    .len()
                    .saturating_add(1)
                    .saturating_add(labels[*child].len()),
                Node::Call(name, children) => children
                    .iter()
                    .fold(name.len().saturating_add(2), |length, id| {
                        length.saturating_add(labels[*id].len()).saturating_add(1)
                    }),
                Node::Binary(op, a, b) => labels[*a]
                    .len()
                    .saturating_add(labels[*b].len())
                    .saturating_add(op.len())
                    .saturating_add(4),
            };
            charge(self.work, length.saturating_add(32))?;
            let label = match node {
                Node::Column(_) => headers[self.bindings[id].ok_or(Error::Invalid)?].clone(),
                Node::Literal(v, _) => query_string(v),
                Node::Aggregate(name, child) => format!("{name} {}", labels[*child]),
                Node::Call(name, children) => format!(
                    "{name}({})",
                    children
                        .iter()
                        .map(|i| labels[*i].as_str())
                        .collect::<Vec<_>>()
                        .join(",")
                ),
                Node::Binary(op, a, b) => format!("({} {op} {})", labels[*a], labels[*b]),
            };
            labels.push(label);
        }
        for (id, label) in &self.query.labels {
            charge(self.work, label.len())?;
            labels[*id] = label.clone();
        }
        Ok(labels)
    }
    fn execute(&mut self, rows: &[Vec<Value>], headers: &[String]) -> Result<Value> {
        let aggregate_ids: Vec<_> = self
            .query
            .nodes
            .iter()
            .enumerate()
            .filter_map(|(id, node)| matches!(node, Node::Aggregate(..)).then_some(id))
            .collect();
        let aggregated = !aggregate_ids.is_empty();
        let mut groups = BTreeMap::<Key, Group>::new();
        let mut records = Vec::new();
        let mut pivots = BTreeSet::new();
        for (source, row) in rows.iter().enumerate() {
            let values = self.values(row, &BTreeMap::new())?;
            if self
                .query
                .filter
                .is_some_and(|id| !matches!(values[id], Value::Bool(true)))
            {
                continue;
            }
            if !aggregated {
                charge(self.work, 64)?;
                records.push((source, BTreeMap::new()));
                continue;
            }
            let group = key(&values, &self.query.group, self.work)?;
            let pivot = key(&values, &self.query.pivot, self.work)?;
            charge(
                self.work,
                128 + aggregate_ids.len() * std::mem::size_of::<Aggregate>(),
            )?;
            charge(
                self.work,
                group
                    .comparison_work()
                    .saturating_add(pivot.comparison_work())
                    .saturating_mul(
                        groups.len().max(pivots.len()).checked_ilog2().unwrap_or(0) as usize + 2,
                    ),
            )?;
            pivots.insert(pivot.copy(self.work)?);
            let group = groups.entry(group).or_insert_with(|| Group {
                source,
                values: BTreeMap::new(),
            });
            let stats = group
                .values
                .entry(pivot)
                .or_insert_with(|| aggregate_ids.iter().map(|_| Aggregate::default()).collect());
            for (&id, stat) in aggregate_ids.iter().zip(stats) {
                let Node::Aggregate(name, child) = self.query.nodes[id] else {
                    unreachable!()
                };
                let value = &values[child];
                if matches!(value, Value::Empty) {
                    continue;
                }
                stat.count += 1;
                if let Value::Number(n) = value {
                    stat.sum.add(*n);
                }
                if matches!(name, "min" | "max")
                    && stat.extreme.as_ref().is_none_or(|previous| {
                        compare(value, previous)
                            == if name == "min" {
                                Ordering::Less
                            } else {
                                Ordering::Greater
                            }
                    })
                {
                    stat.extreme = Some(copy(value, self.work)?);
                }
            }
        }
        for group in groups.into_values() {
            let mut results = BTreeMap::new();
            for (pivot, stats) in group.values {
                let mut aggregates = BTreeMap::new();
                for (&id, mut stat) in aggregate_ids.iter().zip(stats) {
                    let Node::Aggregate(name, _) = self.query.nodes[id] else {
                        unreachable!()
                    };
                    let value = match name {
                        "count" => Value::Number(stat.count as f64),
                        "min" | "max" => stat.extreme.unwrap_or(Value::Empty),
                        "avg" if stat.count == 0 => Value::Empty,
                        "avg" => Value::Number(stat.sum.total() / stat.count as f64),
                        _ => Value::Number(stat.sum.total()),
                    };
                    aggregates.insert(id, value);
                }
                results.insert(pivot, aggregates);
            }
            records.push((group.source, results));
        }
        if records.is_empty() {
            return Ok(Value::Error("#N/A"));
        }
        let mut sorted = Vec::new();
        for record in records {
            let aggregates = record.1.get(&Key(Vec::new()));
            let values = self.values(&rows[record.0], aggregates.unwrap_or(&BTreeMap::new()))?;
            let ids: Vec<_> = self.query.order.iter().map(|(id, _)| *id).collect();
            sorted.push((key(&values, &ids, self.work)?, record));
        }
        charge(
            self.work,
            sorted
                .iter()
                .map(|(key, _)| key.comparison_work())
                .fold(0usize, usize::saturating_add)
                .saturating_mul(sorted.len().checked_ilog2().unwrap_or(0) as usize + 1),
        )?;
        sorted.sort_by(|(a, _), (b, _)| {
            for ((a, b), (_, descending)) in a.0.iter().zip(&b.0).zip(&self.query.order) {
                let order = compare(a, b);
                if order != Ordering::Equal {
                    return if *descending { order.reverse() } else { order };
                }
            }
            Ordering::Equal
        });
        let selected = match &self.query.select {
            Some(ids) => ids.clone(),
            None => self
                .bindings
                .iter()
                .enumerate()
                .filter_map(|(i, b)| b.map(|_| i))
                .collect(),
        };
        let labels = self.labels(headers)?;
        let mut output_columns = Vec::new();
        let mut heading = Vec::new();
        let multiple = selected
            .iter()
            .filter(|id| self.query.aggregated[**id])
            .count()
            > 1;
        for id in selected {
            if self.query.pivot.is_empty() || !self.query.aggregated[id] {
                output_columns.push((id, Key(Vec::new())));
                heading.push(Value::Text(labels[id].clone()));
            } else {
                for pivot in &pivots {
                    charge(
                        self.work,
                        pivot
                            .comparison_work()
                            .saturating_add(labels[id].len())
                            .saturating_add(128),
                    )?;
                    let prefix = pivot
                        .0
                        .iter()
                        .map(query_string)
                        .collect::<Vec<_>>()
                        .join(",");
                    let label =
                        if multiple || self.query.labels.iter().any(|(field, _)| *field == id) {
                            format!("{prefix} {}", labels[id])
                        } else {
                            prefix
                        };
                    charge(self.work, label.len() + 128)?;
                    output_columns.push((id, pivot.copy(self.work)?));
                    heading.push(Value::Text(label));
                }
            }
        }
        if output_columns.is_empty() {
            return Err(Error::Invalid);
        }
        let mut column_formats = BTreeMap::new();
        for (id, _) in &output_columns {
            let pattern = match self.kinds[*id] {
                Kind::Date => "yyyy-mm-dd",
                Kind::Time => "hh:mm:ss",
                Kind::DateTime => "yyyy-mm-dd hh:mm:ss",
                _ => continue,
            };
            if !column_formats.contains_key(id) {
                charge(self.work, pattern.len() + 96)?;
                column_formats.insert(
                    *id,
                    Arc::<str>::from(if self.query.no_format {
                        "General"
                    } else {
                        pattern
                    }),
                );
            }
        }
        let mut icu_patterns = BTreeMap::new();
        if !self.query.no_format {
            for (id, pattern) in &self.query.formats {
                if matches!(
                    self.kinds[*id],
                    Kind::Number | Kind::Date | Kind::Time | Kind::DateTime
                ) {
                    charge(self.work, 96)?;
                    icu_patterns.insert(*id, pattern.as_str());
                    if self.kinds[*id] != Kind::Number {
                        continue;
                    }
                }
                if let Some(pattern) = format_pattern(pattern, self.kinds[*id], self.work)? {
                    column_formats.insert(*id, pattern);
                }
            }
        }
        let mut formats = BTreeMap::new();
        let mut output = Vec::new();
        if heading
            .iter()
            .any(|v| matches!(v,Value::Text(s) if !s.is_empty()))
        {
            output.push(heading);
        }
        for (_, record) in sorted
            .into_iter()
            .step_by(self.query.skipping.max(1))
            .skip(self.query.offset)
            .take(self.query.limit.unwrap_or(usize::MAX))
        {
            charge(self.work, output_columns.len().saturating_mul(64) + 32)?;
            let mut cached = BTreeMap::new();
            let mut row = Vec::new();
            for (id, pivot) in &output_columns {
                if aggregated && self.query.aggregated[*id] && !record.1.contains_key(pivot) {
                    row.push(Value::Text(String::new()));
                    continue;
                }
                if !cached.contains_key(pivot) {
                    let values = self.values(
                        &rows[record.0],
                        record.1.get(pivot).unwrap_or(&BTreeMap::new()),
                    )?;
                    cached.insert(pivot.copy(self.work)?, values);
                }
                let value = &cached[pivot][*id];
                let value_format =
                    if matches!(self.kinds[*id], Kind::Date | Kind::Time | Kind::DateTime)
                        && let Value::Number(n) = value
                        && let Some(pattern) = icu_patterns.get(id)
                    {
                        date_pattern(pattern, *n, self.date1904, self.work)?
                    } else if self.kinds[*id] == Kind::Number
                        && let Value::Number(n) = value
                        && let Some(pattern) = column_formats.get(id)
                        && let Some(icu_pattern) = icu_patterns.get(id)
                    {
                        numeric::format(pattern, icu_pattern, *n, self.work)?
                    } else {
                        None
                    };
                let output_format = if matches!(value, Value::Number(_) | Value::Bool(_))
                    && let Some(pattern) = value_format.as_ref().or_else(|| column_formats.get(id))
                {
                    let kind = match self.kinds[*id] {
                        Kind::Date => FormatKind::Date,
                        Kind::Time => FormatKind::Time,
                        Kind::DateTime => FormatKind::DateTime,
                        Kind::Bool => FormatKind::Logical,
                        _ => FormatKind::Number,
                    };
                    let pattern = if let Value::Number(n) = value
                        && value_format.is_none()
                        && *n < 0.
                        && !self.date1904
                        && !self.query.no_format
                        && matches!(kind, FormatKind::Date | FormatKind::DateTime)
                    {
                        // Excel cannot display negative date serials. A derived
                        // literal display format preserves the numeric value and
                        // the Google date appearance in both the editor and XLSX.
                        charge(self.work, 64)?;
                        let text = super::super::dates::text(
                            &n.to_string(),
                            pattern,
                            self.date1904,
                            false,
                            *self.work,
                            self.work,
                        )
                        .map_err(|_| Error::Limit)?
                        .ok_or(Error::Invalid)?;
                        charge(self.work, text.len().saturating_mul(2).saturating_add(64))?;
                        Arc::<str>::from(text.chars().flat_map(|c| ['\\', c]).collect::<String>())
                    } else {
                        pattern.clone()
                    };
                    Some((pattern, kind))
                } else {
                    None
                };
                if self.query.no_values {
                    let text = if self.query.no_format || matches!(value, Value::Empty) {
                        String::new()
                    } else if let Some((pattern, _)) = output_format {
                        super::super::number_format::text(
                            value.numeric().ok_or(Error::Invalid)?,
                            &pattern,
                            self.date1904,
                            super::super::number_format::Mode::ExcelDisplay,
                            self.work,
                        )
                        .ok_or(Error::Limit)?
                    } else {
                        charge(
                            self.work,
                            match value {
                                Value::Text(s) | Value::UninternedText(s) => s.len(),
                                _ => 32,
                            },
                        )?;
                        query_string(value)
                    };
                    row.push(Value::Text(text));
                } else {
                    if let Some(format) = output_format {
                        charge(self.work, 96)?;
                        formats.insert((output.len(), row.len()), format);
                    }
                    row.push(if matches!(value, Value::Empty) {
                        Value::Text(String::new())
                    } else {
                        copy(value, self.work)?
                    });
                }
            }
            output.push(row);
        }
        Ok(if output.is_empty() {
            Value::Error("#N/A")
        } else {
            Value::Matrix(output, formats)
        })
    }
}
fn unix_day(serial: f64, date1904: bool) -> Option<i64> {
    let day = serial.floor()
        + days_from_civil(
            if date1904 { 1904 } else { 1899 },
            if date1904 { 1 } else { 12 },
            if date1904 { 1 } else { 31 },
        ) as f64
        - f64::from(!date1904 && serial >= 60.);
    // Bound before converting to an integer or calling calendar arithmetic.
    (day >= days_from_civil(1, 1, 1) as f64 && day < days_from_civil(10000, 1, 1) as f64)
        .then_some(day as i64)
}
// ICU fields are independent: M is always a month, m a minute, h a 12-hour
// clock, and H a 24-hour clock. Excel's tokens depend on neighboring fields.
// Derive a literal Excel display format per result while retaining its numeric
// value and temporal type, including through XLSX and nested QUERY calls.
fn date_pattern(
    pattern: &str,
    serial: f64,
    date1904: bool,
    work: &mut usize,
) -> Result<Option<Arc<str>>> {
    charge(work, pattern.len().saturating_mul(16).saturating_add(256))?;
    let Some(day) = unix_day(serial, date1904) else {
        return Ok(None);
    };
    let (year, month, date) = civil_from_days(day);
    let millis = (serial.rem_euclid(1.) * 86400000.).round() as u64 % 86400000;
    let hour = millis / 3600000;
    let weekday = (day + 4).rem_euclid(7) as usize;
    // ICU selects noon using displayed minutes and seconds, even when the
    // period comes first. Quoted letters do not make those fields visible.
    let (mut has_minute, mut has_second, mut quoted) = (false, false, false);
    for c in pattern.chars() {
        if c == '\'' {
            quoted = !quoted;
        } else if !quoted {
            has_minute |= c == 'm';
            has_second |= c == 's';
        }
    }
    let noon = hour == 12
        && (!has_minute || millis / 60000 % 60 == 0)
        && (!has_second || millis / 1000 % 60 == 0);
    let mut output = String::new();
    quoted = false;
    let mut chars = pattern.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\'' {
            if chars.peek() == Some(&'\'') {
                chars.next();
                output.push('\'');
            } else {
                quoted = !quoted;
            }
            continue;
        }
        if quoted || !c.is_ascii_alphabetic() {
            output.push(c);
            continue;
        }
        let mut count = 1;
        while chars.peek() == Some(&c) {
            chars.next();
            count += 1;
        }
        let number = match c {
            'G' => {
                // QUERY's supported Gregorian dates have years 1..=9999.
                output.push_str(match count {
                    4 => "Anno Domini",
                    5 => "A",
                    _ => "AD",
                });
                None
            }
            'u' | 'r' => Some(year as u64),
            'g' => Some((day + 2440588) as u64), // ICU's integer Julian day.
            'A' => Some(millis),
            // Gregorian U falls back to numeric y, including two-digit years.
            'y' | 'Y' | 'U' => {
                // The current English/US query locale starts weeks on Sunday
                // and assigns the week containing January 1 to the new year.
                let year = if c == 'Y' {
                    civil_from_days(day + 6 - weekday as i64).0
                } else {
                    year
                };
                Some(if count == 2 { year % 100 } else { year } as u64)
            }
            'M' | 'L' if count <= 2 => Some(month.into()),
            'M' | 'L' if count <= 5 => {
                let name = [
                    "January",
                    "February",
                    "March",
                    "April",
                    "May",
                    "June",
                    "July",
                    "August",
                    "September",
                    "October",
                    "November",
                    "December",
                ][month as usize - 1];
                output.push_str(
                    &name[..match count {
                        3 => 3,
                        5 => 1,
                        _ => name.len(),
                    }],
                );
                None
            }
            'd' => Some(date.into()),
            'D' => Some((day - days_from_civil(year, 1, 1) + 1) as u64),
            'w' => {
                // Match Y's en_US week-year, including December's week 1.
                let end = day + 6 - weekday as i64;
                let week_year = civil_from_days(end).0;
                Some(((end - days_from_civil(week_year, 1, 1)) / 7 + 1) as u64)
            }
            'W' => {
                let first_weekday = (days_from_civil(year, month.into(), 1) + 4).rem_euclid(7);
                Some(((i64::from(date) - 1 + first_weekday) / 7 + 1) as u64)
            }
            'F' => Some(u64::from((date - 1) / 7 + 1)),
            'e' if count <= 2 => Some(weekday as u64 + 1),
            'c' if count <= 2 => {
                // Standalone numeric weekdays never pad, even with cc.
                output.push_str(&(weekday + 1).to_string());
                None
            }
            'E' | 'e' | 'c' if count <= 6 => {
                let name = [
                    "Sunday",
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                ][weekday];
                output.push_str(
                    &name[..match count {
                        4 => name.len(),
                        5 => 1,
                        6 => 2,
                        _ => 3,
                    }],
                );
                None
            }
            'Q' | 'q' if count <= 5 => {
                let quarter = (month - 1) / 3 + 1;
                match count {
                    3 => {
                        output.push_str(&format!("Q{quarter}"));
                        None
                    }
                    4 => {
                        output.push_str(
                            ["1st quarter", "2nd quarter", "3rd quarter", "4th quarter"]
                                [quarter as usize - 1],
                        );
                        None
                    }
                    5 => {
                        output.push_str(&quarter.to_string());
                        None
                    }
                    _ => Some(quarter.into()),
                }
            }
            'H' => Some(hour),
            'h' => Some(if hour % 12 == 0 { 12 } else { hour % 12 }),
            'K' => Some(hour % 12),
            'k' => Some(if hour == 0 { 24 } else { hour }),
            'm' => Some(millis / 60000 % 60),
            's' => Some(millis / 1000 % 60),
            'S' => {
                let fraction = format!("{:03}", millis % 1000);
                output.push_str(&fraction[..count.min(3)]);
                output.extend(std::iter::repeat_n('0', count.saturating_sub(3)));
                None
            }
            'a' | 'b' | 'B' => {
                // ICU's English day-period rules suppress ambiguous midnight
                // names. Widths above five use wide noon but narrow AM/PM.
                output.push_str(if c != 'a' && noon {
                    if count == 5 { "n" } else { "noon" }
                } else if c == 'B' {
                    match hour {
                        6..=11 => "in the morning",
                        12..=17 => "in the afternoon",
                        18..=20 => "in the evening",
                        _ => "at night",
                    }
                } else if count >= 5 {
                    if hour >= 12 { "p" } else { "a" }
                } else if hour >= 12 {
                    "PM"
                } else {
                    "AM"
                });
                None
            }
            _ => return Ok(None),
        };
        if let Some(number) = number {
            output.push_str(&format!("{number:0count$}"));
        }
    }
    if quoted {
        return Ok(None);
    }
    charge(work, output.len().saturating_mul(3).saturating_add(64))?;
    Ok(Some(Arc::from(
        output.chars().flat_map(|c| ['\\', c]).collect::<String>(),
    )))
}

// Translate ICU numeric quoting and Boolean display strings to Excel masks.
fn format_pattern(pattern: &str, kind: Kind, work: &mut usize) -> Result<Option<Arc<str>>> {
    charge(work, pattern.len().saturating_mul(8).saturating_add(256))?;
    if matches!(kind, Kind::Text | Kind::Null) {
        return Ok(None);
    }
    let literal = |text: &str| text.chars().flat_map(|c| ['\\', c]).collect::<String>();
    if kind == Kind::Bool {
        let Some((yes, no)) = pattern
            .split_once(':')
            .filter(|(_, no)| !no.is_empty() && !no.contains(':'))
        else {
            return Ok(None);
        };
        let yes = literal(yes);
        return Ok(Some(Arc::from(format!("{yes};{yes};{}", literal(no)))));
    }
    let mut output = String::new();
    let mut quoted = false;
    let mut chars = pattern.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\'' {
            if chars.peek() == Some(&'\'') {
                chars.next();
                output.push_str("\\'");
            } else {
                quoted = !quoted;
            }
        } else if quoted || matches!(c, '_' | '*' | '"' | '\\' | '[' | ']') {
            output.push('\\');
            output.push(c);
        } else {
            if c.is_alphabetic() && c != 'E' || c == '/' {
                output.push('\\');
            }
            output.push(c);
        }
    }
    if quoted {
        return Ok(None);
    }
    Ok(Some(Arc::from(output)))
}

fn query_string(value: &Value) -> String {
    match value {
        Value::Bool(b) => b.to_string(),
        Value::Empty => "null".into(),
        _ => strings::string(value).into_owned(),
    }
}

impl Calculation<'_> {
    pub(super) fn query(&mut self, args: &[Expr], pos: Coord, depth: usize) -> Option<Value> {
        if !(2..=3).contains(&args.len()) {
            return Some(Value::Error("#ERROR!"));
        }
        let data = self.eval(&args[0], pos, depth + 1, true)?;
        if matches!(data, Value::Error(_) | Value::LiteralError(_)) {
            return Some(data);
        }
        let text = self.eval(&args[1], pos, depth + 1, true)?;
        let text = self.scalar(text, pos, depth + 1)?;
        if matches!(text, Value::Error(_) | Value::LiteralError(_)) {
            return Some(text);
        }
        let Value::Text(text) = text else {
            return Some(Value::Error("#VALUE!"));
        };
        let mut header_count = -1.;
        if let Some(arg) = args.get(2) {
            let value = self.eval(arg, pos, depth + 1, true)?;
            let value = self.scalar(value, pos, depth + 1)?;
            if matches!(value, Value::Error(_) | Value::LiteralError(_)) {
                return Some(value);
            }
            header_count = match value.numeric() {
                Some(n) if n.is_finite() && n >= -1. => n.trunc(),
                _ => return Some(Value::Error("#VALUE!")),
            };
        }
        let mut query = match parser::parse(&text, self.book.date1904, &mut self.work) {
            Ok(query) => query,
            Err(Error::Invalid) => return Some(Value::Error("#VALUE!")),
            Err(Error::Limit) => return None,
        };
        let (data, input_formats) = match data {
            Value::Matrix(rows, formats) => (Value::Matrix(rows, Default::default()), formats),
            value => (value, BTreeMap::new()),
        };
        let origin = match &data {
            Value::Single(a) => Some(*a),
            Value::Range(a, b) if a.0 == b.0 => Some((a.0, a.1.min(b.1), a.2.min(b.2))),
            _ => None,
        };
        let mut row_indices = None;
        let mut source_height = 0;
        let mut data = if let Value::Range(a, b) = data
            && a.0 == b.0
            && query.filter.is_some()
        {
            let start = (a.0, a.1.min(b.1), a.2.min(b.2));
            let end = (a.0, a.1.max(b.1), a.2.max(b.2));
            self.read_spill_range(start, end)?;
            source_height = end.1 - start.1 + 1;
            let leading = if header_count < 0. {
                1
            } else {
                header_count as usize
            }
            .min(source_height);
            self.work = self.work.checked_sub(leading.checked_mul(64)?)?;
            let mut indices: BTreeSet<usize> = (0..leading).collect();
            for &(sheet, row, col) in self
                .values
                .range(start..=end)
                .map(|(p, _)| p)
                .chain(self.expressions.range(start..=end).map(|(p, _)| p))
                .chain(self.visiting.range(start..=end))
            {
                self.work = self.work.checked_sub(64)?;
                if sheet == start.0 && (start.2..=end.2).contains(&col) {
                    indices.insert(row - start.1);
                }
            }
            // Header guessing must see the first gap, even when all other
            // implicit blank rows can be excluded by the filter.
            if header_count < 0. {
                let first_gap = indices
                    .iter()
                    .enumerate()
                    .find_map(|(i, r)| (*r != i).then_some(i))
                    .unwrap_or(indices.len());
                if first_gap < source_height {
                    self.work = self.work.checked_sub(64)?;
                    indices.insert(first_gap);
                }
            }
            if indices.is_empty() {
                self.work = self.work.checked_sub(64)?;
                indices.insert(0);
            }
            self.work = self.work.checked_sub(indices.len().checked_mul(32)?)?;
            let indices: Vec<_> = indices.into_iter().collect();
            let mut rows = Vec::with_capacity(indices.len());
            for &row in &indices {
                let left = (start.0, start.1 + row, start.2);
                let right = (start.0, start.1 + row, end.2);
                rows.push(self.matrix(Value::Range(left, right), depth + 1)?.pop()?);
            }
            row_indices = Some(indices);
            rows
        } else {
            self.matrix(data, depth + 1)?
        };
        let width = data.first()?.len();
        if width == 0 || data.iter().any(|row| row.len() != width) {
            return Some(Value::Error("#VALUE!"));
        }
        for value in data.iter().flatten() {
            if matches!(value, Value::Error(_) | Value::LiteralError(_)) {
                return Some(value.clone());
            }
        }
        let mut count = header_count.max(0.) as usize;
        if header_count < 0. && data.len() > 1 {
            // Leading textual rows above numeric/boolean data are headers.
            // Locate the last typed row once; do not repeatedly scan the tail
            // for each candidate header in a long text column.
            self.work = self
                .work
                .checked_sub(data.len().checked_mul(width)?.checked_mul(2)?)?;
            let last_typed = data
                .iter()
                .rposition(|row| {
                    row.iter()
                        .any(|v| matches!(Kind::value(v), Kind::Number | Kind::Bool))
                })
                .unwrap_or(0);
            while count < last_typed
                && data[count].iter().any(|v| Kind::value(v) == Kind::Text)
                && data[count]
                    .iter()
                    .all(|v| matches!(Kind::value(v), Kind::Text | Kind::Null))
            {
                count += 1;
            }
        }
        count = count.min(data.len());
        self.work = self.work.checked_sub(width.checked_mul(128)?)?;
        let mut headers = vec![String::new(); width];
        for row in data.drain(..count) {
            for (column, value) in row.into_iter().enumerate() {
                let s = strings::string(&value);
                if !s.is_empty() {
                    self.work = self.work.checked_sub(s.len() + 1)?;
                    if !headers[column].is_empty() {
                        headers[column].push(' ');
                    }
                    headers[column].push_str(&s);
                }
            }
        }
        self.work = self
            .work
            .checked_sub(data.len().checked_mul(width)?.checked_mul(4)?)?;
        let kind_at = |row: usize, column: usize, value: &Value| {
            let kind = Kind::value(value);
            if kind != Kind::Number {
                return kind;
            }
            let relative_row = row_indices
                .as_ref()
                .map_or(count + row, |indices| indices[count + row]);
            let coord = origin.map(|(sheet, top, left)| (sheet, top + relative_row, left + column));
            let format = input_formats
                .get(&(relative_row, column))
                .map(|(_, kind)| *kind)
                .or_else(|| {
                    coord
                        .and_then(|p| self.spill_formats.get(&p))
                        .map(|(_, kind)| *kind)
                })
                .or_else(|| {
                    coord
                        .and_then(|p| self.formats.get(&p))
                        .map(|format| format.kind)
                });
            match format {
                Some(FormatKind::Date) => Kind::Date,
                Some(FormatKind::Time) => Kind::Time,
                Some(FormatKind::DateTime) => Kind::DateTime,
                _ => kind,
            }
        };
        let mut types = vec![Kind::Text; width];
        for column in 0..width {
            let mut counts = BTreeMap::<Kind, usize>::new();
            for (row, values) in data.iter().enumerate() {
                let kind = kind_at(row, column, &values[column]);
                if kind != Kind::Null {
                    *counts.entry(kind).or_default() += 1;
                }
            }
            if let Some((kind, _)) = counts.into_iter().max_by_key(|(_, count)| *count) {
                types[column] = kind;
            }
            for (row, values) in data.iter_mut().enumerate() {
                if kind_at(row, column, &values[column]) != types[column] {
                    values[column] = Value::Empty;
                }
            }
        }
        let result = (|| {
            // SELECT * includes columns absent from the other clauses too.
            if query.select.is_none() {
                let mut ids = Vec::new();
                for column in 0..width {
                    let name = format!("Col{}", column + 1);
                    let id = if let Some(id) = query
                        .nodes
                        .iter()
                        .position(|n| matches!(n, Node::Column(s) if column_index(s, origin.map(|p| p.2)) == Some(column)))
                    {
                        id
                    } else {
                        charge(&mut self.work, name.len() + 128)?;
                        let id = query.nodes.len();
                        query.nodes.push(Node::Column(name));
                        query.aggregated.push(false);
                        id
                    };
                    ids.push(id);
                }
                query.select = Some(ids);
            }
            let mut evaluator = Evaluator::new(
                &query,
                &types,
                origin.map(|p| p.2),
                self.book.date1904,
                self.now_ms,
                &mut self.work,
            )?;
            if let Some(indices) = row_indices
                && data.len() < source_height - count
            {
                charge(evaluator.work, width.saturating_mul(32))?;
                let blank = vec![Value::Empty; width];
                let values = evaluator.values(&blank, &BTreeMap::new())?;
                if query
                    .filter
                    .is_some_and(|id| matches!(values[id], Value::Bool(true)))
                {
                    // A null predicate can select implicit rows. Preserve their
                    // positions and multiplicity; never silently discard them.
                    charge(
                        evaluator.work,
                        (source_height - count)
                            .saturating_mul(width.saturating_mul(32).saturating_add(32)),
                    )?;
                    let mut present = indices.into_iter().skip(count).zip(data).peekable();
                    data = (count..source_height)
                        .map(|row| {
                            if present.peek().is_some_and(|(index, _)| *index == row) {
                                present.next().unwrap().1
                            } else {
                                blank.clone()
                            }
                        })
                        .collect();
                }
            }
            evaluator.execute(&data, &headers)
        })();
        match result {
            Ok(value) => Some(value),
            Err(Error::Invalid) => Some(Value::Error("#VALUE!")),
            Err(Error::Limit) => None,
        }
    }
}
