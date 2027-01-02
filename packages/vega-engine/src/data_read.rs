use super::*;

#[derive(Debug)]
pub(crate) enum ReadError {
    Ingestion(String),
    Fatal(String),
}

impl From<String> for ReadError {
    fn from(error: String) -> Self {
        Self::Fatal(error)
    }
}

impl From<&str> for ReadError {
    fn from(error: &str) -> Self {
        Self::Fatal(error.into())
    }
}

impl From<ReadError> for String {
    fn from(error: ReadError) -> Self {
        match error {
            ReadError::Ingestion(message) | ReadError::Fatal(message) => message,
        }
    }
}

type ReadResult<T> = std::result::Result<T, ReadError>;

fn format_type(format: &Value, budget: &mut Budget) -> ReadResult<String> {
    let kind = match format.get("type") {
        None | Some(Value::Null) => "json".into(),
        Some(Value::String(kind)) if kind.is_empty() => "json".into(),
        Some(Value::String(kind)) => {
            budget.charge(kind.len())?;
            String::from_utf16_lossy(kind)
        }
        Some(_) => return Err(ReadError::Ingestion("Invalid data format type.".into())),
    };
    if !matches!(kind.as_str(), "json" | "topojson" | "csv" | "tsv" | "dsv") {
        return Err(ReadError::Ingestion(format!(
            "Unknown data format type: {kind}"
        )));
    }
    Ok(kind)
}

#[cfg(test)]
mod tuple_read_tests {
    use super::*;
    #[test]
    fn automatic_parse_infers_present_array_index_fields() {
        let format = object([("parse".into(), string("auto"))]);
        let rows = read_data(
            r#"[["1","true"],["2","false"]]"#,
            &format,
            &mut Budget::new(10000, 1000),
        )
        .unwrap();
        assert_eq!(rows[0].get("0"), Some(R::Number(1.)));
        assert_eq!(rows[1].get("0"), Some(R::Number(2.)));
        assert_eq!(rows[0].get("1"), Some(R::Bool(true)));
        assert_eq!(rows[1].get("1"), Some(R::Bool(false)));
    }

    #[test]
    fn json_array_rows_keep_array_shape_while_scalars_use_data_wrappers() {
        let rows = read_data(
            r#"[[1,2],3,{"x":4}]"#,
            &Value::Null,
            &mut Budget::new(10000, 1000),
        )
        .unwrap();
        assert!(matches!(rows[0], R::Array(_)));
        assert_eq!(rows[0].field("0"), R::Number(1.));
        assert_eq!(rows[1].field("data"), R::Number(3.));
        assert_eq!(rows[2].field("x"), R::Number(4.));
    }
}
pub fn read_data(source: &str, format: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    // Inline ingestion propagates content errors; only URL loads may warn and
    // continue with an empty dataset.
    read_loaded(source, format, budget).map_err(String::from)
}

pub(crate) fn read_loaded(source: &str, format: &Value, budget: &mut Budget) -> ReadResult<Vec<R>> {
    budget.charge(source.len())?;
    let kind = format_type(format, budget)?;
    let rows = match kind.as_str() {
        "json" | "topojson" => {
            let parsed = mcp_protocol_rust::json::parse(
                source.as_bytes(),
                mcp_protocol_rust::json::Limits {
                    max_depth: 128,
                    ..Default::default()
                },
            )
            .map_err(|error| {
                use mcp_protocol_rust::json::ErrorKind;
                match error.kind {
                    ErrorKind::UnexpectedValue
                    | ErrorKind::UnexpectedEnd
                    | ErrorKind::InvalidString
                    | ErrorKind::InvalidNumber
                    | ErrorKind::TrailingData => ReadError::Ingestion(error.to_string()),
                    _ => ReadError::Fatal(error.to_string()),
                }
            })?;
            return values(parsed, format, budget);
        }
        "csv" | "tsv" | "dsv" => {
            let delimiter = match kind.as_str() {
                "csv" => ',',
                "tsv" => '\t',
                _ => text(get(format, "delimiter"))
                    .chars()
                    .next()
                    .ok_or("DSV format requires a delimiter")?,
            };
            let mut records = delimited(source, delimiter, budget)?;
            let headers = if let Value::Array(headers) = get(format, "header") {
                headers.iter().map(text).collect::<Vec<_>>()
            } else if records.is_empty() {
                vec![]
            } else {
                records.remove(0)
            };
            let mut rows = Vec::new();
            for record in records {
                budget.charge(headers.len())?;
                rows.push(R::object(headers.iter().enumerate().map(|(i, h)| {
                    (
                        h.clone(),
                        R::string(record.get(i).map(String::as_str).unwrap_or("")),
                    )
                })))
            }
            rows
        }
        _ => unreachable!("format type was validated"),
    };
    parse_rows(rows, format, budget)
}

pub fn read_values(value: Value, format: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    format_type(format, budget).map_err(String::from)?;
    values(value, format, budget).map_err(String::from)
}

fn values(mut value: Value, format: &Value, budget: &mut Budget) -> ReadResult<Vec<R>> {
    if format.get("type").is_some_and(|v| text(v) == "topojson") {
        if let Some(path) = property_path(format, budget)? {
            let mut selected = Some(&value);
            for key in path {
                let name = String::from_utf16_lossy(&key);
                let current = selected
                    .filter(|value| !matches!(value, Value::Null))
                    .ok_or_else(|| {
                        ReadError::Ingestion(format!(
                            "Cannot read property '{name}' of null or undefined"
                        ))
                    })?;
                budget.charge(key.len().saturating_add(match current {
                    Value::Object(fields) => fields.len(),
                    _ => 1,
                }))?;
                selected = match current {
                    Value::Object(fields) => fields
                        .iter()
                        .find(|(field, _)| field == &key)
                        .map(|(_, value)| value),
                    Value::Array(values) => name
                        .parse::<usize>()
                        .ok()
                        .filter(|index| index.to_string() == name)
                        .and_then(|index| values.get(index)),
                    _ => None,
                };
                if selected.is_none()
                    && matches!(name.as_str(), "constructor" | "prototype" | "__proto__")
                {
                    return Err(ReadError::Ingestion(format!("Illegal property: {name}")));
                }
            }
            let selected = selected
                .filter(|value| !matches!(value, Value::Null))
                .ok_or_else(|| {
                    ReadError::Ingestion("Cannot convert undefined or null to object".into())
                })?;
            crate::value::work(selected, budget, 0)?;
            value = selected.clone();
        }
        return super::topology::read(value, format, budget)?
            .iter()
            .map(|row| R::from_value(row, budget, 0).map_err(ReadError::Fatal))
            .collect();
    }
    let value = R::from_value(&value, budget, 0)?;
    runtime(value, format, budget)
}

pub(crate) fn read_runtime(value: R, format: &Value, budget: &mut Budget) -> Result<Vec<R>> {
    format_type(format, budget).map_err(String::from)?;
    runtime(value, format, budget).map_err(String::from)
}

fn runtime(mut value: R, format: &Value, budget: &mut Budget) -> ReadResult<Vec<R>> {
    if let Some(path) = property_path(format, budget)? {
        for key in path {
            let key = String::from_utf16_lossy(&key);
            budget.charge(
                key.len()
                    + match &value {
                        R::Object(fields) => fields.borrow().len(),
                        R::Array(array) => array.borrow().fields.len(),
                        _ => 1,
                    },
            )?;
            if matches!(value, R::Null | R::Undefined) {
                return Err(ReadError::Ingestion(format!(
                    "Cannot read properties of {} (reading '{key}')",
                    value.text()
                )));
            }
            let next = value.get(&key);
            if next.is_none() && matches!(key.as_str(), "constructor" | "prototype" | "__proto__") {
                return Err(ReadError::Ingestion(format!("Illegal property: {key}")));
            }
            value = next.unwrap_or(R::Undefined);
        }
        if matches!(value, R::Null | R::Undefined) {
            return Err(ReadError::Ingestion(
                "Cannot convert undefined or null to object".into(),
            ));
        }
    }
    let rows = match value {
        R::Array(rows) => {
            budget.items(rows.borrow().values.len())?;
            budget.charge(rows.borrow().values.len())?;
            rows.borrow().values.clone()
        }
        R::Null | R::Undefined => vec![],
        value => vec![value],
    };
    let rows: Vec<R> = rows
        .into_iter()
        .map(|row| {
            if matches!(row, R::Object(_) | R::Array(_)) {
                row
            } else {
                R::object([("data".into(), row)])
            }
        })
        .collect();
    parse_rows(rows, format, budget)
}

fn property_path(format: &Value, budget: &mut Budget) -> ReadResult<Option<Vec<Vec<u16>>>> {
    let path = match format.get("property") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(path)) if path.is_empty() => return Ok(None),
        Some(Value::String(path)) => path,
        Some(_) => {
            return Err(ReadError::Ingestion(
                "Format property must be a string.".into(),
            ));
        }
    };
    budget.charge(path.len())?;
    use crate::expression::accessor::{AccessPathError, selection_path};
    selection_path(path, path.len(), budget)
        .map(Some)
        .map_err(|error| match error {
            AccessPathError::Invalid(error) => ReadError::Ingestion(error),
            AccessPathError::Fatal(error) => ReadError::Fatal(error),
        })
}

fn parse_rows(mut rows: Vec<R>, format: &Value, budget: &mut Budget) -> ReadResult<Vec<R>> {
    budget.items(rows.len())?;
    if rows.is_empty() {
        return Ok(rows);
    }
    let schema = get(format, "parse");
    if let Value::Object(fields) = schema {
        for (name, kind) in fields {
            budget.charge(name.len().saturating_add(1))?;
            let Value::String(kind) = kind else {
                return Err(ReadError::Ingestion(format!(
                    "Illegal format pattern: {}",
                    String::from_utf16_lossy(name)
                )));
            };
            budget.charge(kind.len())?;
            let kind = String::from_utf16_lossy(kind);
            if !matches!(
                kind.as_str(),
                "unknown" | "number" | "integer" | "boolean" | "string" | "date"
            ) && !kind.starts_with("date:")
                && !kind.starts_with("utc:")
            {
                return Err(ReadError::Ingestion(format!(
                    "Illegal format pattern: {}:{kind}",
                    String::from_utf16_lossy(name)
                )));
            }
        }
        for row in &mut rows {
            for (name, kind) in fields {
                budget.charge(1)?;
                let name = String::from_utf16_lossy(name);
                let value = row.field(&name);
                row.set_field(&name, parse_value(value, &text(kind), budget)?, budget)?
            }
        }
    } else if matches!(schema, Value::String(_)) && text(schema) == "auto" {
        let fields = rows
            .first()
            .map(|row| row.enumerable_fields(budget))
            .transpose()?
            .unwrap_or_default();
        for (key, _) in fields {
            let f = String::from_utf16_lossy(&key);
            let (mut boolean, mut numeric, mut date) = (true, true, true);
            for row in &rows {
                budget.charge(1)?;
                let value = row.field(&f);
                if matches!(value, R::Null | R::Undefined)
                    || matches!(value, R::Number(n) if n.is_nan())
                {
                    continue;
                }
                let source = value.text();
                budget.charge(source.len())?;
                boolean &= matches!(value, R::Bool(_))
                    || matches!(&value, R::String(_) if matches!(source.as_str(), "true" | "false"));
                numeric &= !matches!(value, R::Date(_)) && !value.number().is_nan();
                if date {
                    date = crate::expression::date::timestamp(&R::string(source)).is_finite();
                }
                if !boolean && !numeric && !date {
                    break;
                }
            }
            let kind = if boolean {
                "boolean"
            } else if numeric {
                "number"
            } else if date {
                "date"
            } else {
                "string"
            };
            for row in &mut rows {
                let v = row.field(&f);
                row.set_field(&f, parse_value(v, kind, budget)?, budget)?
            }
        }
    }
    Ok(rows)
}
fn parse_value(value: R, kind: &str, budget: &mut Budget) -> Result<R> {
    if kind == "unknown" {
        return Ok(value);
    }
    let source = value.text();
    budget.charge(source.len().saturating_add(1))?;
    if matches!(value, R::Null | R::Undefined) || source.is_empty() {
        return Ok(R::Null);
    }
    Ok(match kind {
        "number" | "integer" => R::Number(value.number()),
        "boolean" => R::Bool(source != "false" && source != "0" && value.truthy()),
        "string" => R::string(source),
        "date" => match value {
            R::Date(_) | R::Number(_) => value,
            _ => R::Number(crate::expression::date::timestamp(&R::string(source))),
        },
        _ if kind.starts_with("date:") || kind.starts_with("utc:") => {
            let (_, pattern) = kind.split_once(':').unwrap();
            let pattern = pattern.trim_matches(['\'', '"']);
            crate::expression::date::call(
                "utcParse",
                &[value, R::string(pattern)],
                &Value::Null,
                budget,
            )?
        }
        _ => return Err(format!("Unsupported data parse type: {kind}")),
    })
}

fn delimited(source: &str, delimiter: char, budget: &mut Budget) -> Result<Vec<Vec<String>>> {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    if source.is_empty() {
        return Ok(vec![]);
    }
    let mut chars = source.chars().peekable();
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut ended = false;
    while let Some(c) = chars.next() {
        ended = false;
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"')
                } else {
                    quoted = false
                }
            } else {
                cell.push(c)
            }
            continue;
        }
        if c == '"' && cell.is_empty() {
            quoted = true
        } else if c == delimiter {
            row.push(std::mem::take(&mut cell));
            budget.items(row.len())?
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut cell));
            budget.items(row.len())?;
            rows.push(std::mem::take(&mut row));
            budget.items(rows.len())?;
            ended = true
        } else {
            cell.push(c)
        }
    }
    if quoted && source.ends_with("\r\n") {
        // d3-dsv's quoted EOF token retains the CR, but its trimmed input
        // boundary excludes the final LF. A lone trailing LF is retained.
        cell.pop();
    }
    if !ended {
        row.push(cell);
        budget.items(row.len())?;
        rows.push(row);
        budget.items(rows.len())?
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorded_reader_coercions_and_date_inference() {
        let fixtures = mcp_protocol_rust::json::parse(
            include_bytes!("../test/read-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(fixtures) = fixtures else {
            panic!("fixture array")
        };
        for case in &fixtures {
            let rows = read_data(
                &text(get(case, "source")),
                get(case, "format"),
                &mut Budget::new(100_000, 1000),
            )
            .unwrap();
            let Value::Array(expected) = get(case, "expected") else {
                panic!("expected array")
            };
            assert_eq!(rows.len(), expected.len());
            for (row, expected) in rows.iter().zip(expected) {
                let value = row.field("x");
                let kind = match value {
                    R::Null => "null",
                    R::Number(_) => "number",
                    R::Date(_) => "date",
                    R::String(_) => "string",
                    R::Bool(_) => "boolean",
                    _ => "other",
                };
                assert_eq!(
                    kind,
                    text(get(expected, "type")),
                    "{}",
                    text(get(case, "name"))
                );
                if matches!(kind, "number" | "date") && value.number().is_finite() {
                    assert_eq!(
                        value.number(),
                        number(get(expected, "value")),
                        "{}",
                        text(get(case, "name"))
                    );
                } else {
                    assert_eq!(
                        value.text(),
                        text(get(expected, "value")),
                        "{}",
                        text(get(case, "name"))
                    );
                }
            }
        }
    }

    #[test]
    fn auto_inference_is_bounded() {
        let rows = vec![R::object([("x".into(), R::string("x".repeat(1000)))])];
        let format = object([("parse".into(), string("auto"))]);
        assert!(parse_rows(rows, &format, &mut Budget::new(100, 1000)).is_err());
    }

    #[test]
    fn unsupported_coordinate_shapes_are_not_ingestion_outcomes() {
        let format = object([
            ("type".into(), string("topojson")),
            ("feature".into(), string("x")),
        ]);
        assert!(matches!(
            read_loaded(
                r#"{"objects":{"x":{"type":"Point","coordinates":[2]}},"arcs":[]}"#,
                &format,
                &mut Budget::new(10000, 1000)
            ),
            Err(ReadError::Fatal(_))
        ));
        assert!(matches!(
            read_loaded("{bad", &Value::Null, &mut Budget::new(10000, 1000)),
            Err(ReadError::Ingestion(_))
        ));
        assert!(matches!(
            read_loaded("{bad", &Value::Null, &mut Budget::new(1, 1000)),
            Err(ReadError::Fatal(_))
        ));
    }
}

#[cfg(test)]
mod property_topology_tests {
    use super::*;
    #[test]
    fn recorded_property_and_topology_outcomes_preserve_loaded_vs_inline_errors() {
        let cases = mcp_protocol_rust::json::parse(
            include_bytes!("../test/property-topology-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = cases else { panic!() };
        for case in cases {
            let source = text(get(&case, "source"));
            let format = get(&case, "format");
            let mut budget = Budget::new(100_000, 10000);
            let result = read_loaded(&source, format, &mut budget);
            if get(&case, "warning") == &Value::Bool(true) {
                assert!(
                    matches!(result, Err(ReadError::Ingestion(_))),
                    "{}: {result:?}",
                    text(get(&case, "name"))
                );
            } else {
                let rows = result
                    .unwrap_or_else(|error| panic!("{}: {error:?}", text(get(&case, "name"))));
                let actual = Value::Array(
                    rows.into_iter()
                        .map(|row| row.into_value(&mut budget, 0).unwrap())
                        .collect(),
                );
                assert_eq!(&actual, get(&case, "rows"), "{}", text(get(&case, "name")));
            }
            assert_eq!(
                read_data(&source, format, &mut budget).is_err(),
                get(&case, "inlineError") == &Value::Bool(true),
                "{}",
                text(get(&case, "name"))
            );
        }
    }
}

#[cfg(test)]
mod traversal_budget_tests {
    use super::*;
    #[test]
    fn property_parser_and_topology_work_failures_stay_fatal() {
        let format = object([("property".into(), string(&vec!["x"; 20].join(".")))]);
        assert!(matches!(
            read_loaded("{}", &format, &mut Budget::new(10000, 5)),
            Err(ReadError::Fatal(_))
        ));
        let format = object([
            ("type".into(), string("topojson")),
            ("feature".into(), string("x")),
        ]);
        let source = r#"{"objects":{"x":{"type":"Point","coordinates":[1,2]}},"arcs":[]}"#;
        assert!(matches!(
            read_loaded(source, &format, &mut Budget::new(source.len() + 10, 1000)),
            Err(ReadError::Fatal(_))
        ));
        assert!(matches!(
            read_loaded(source, &format, &mut Budget::new(10000, 1)),
            Err(ReadError::Fatal(_))
        ));
        let mut geometry = object([
            ("type".into(), string("Point")),
            (
                "coordinates".into(),
                Value::Array(vec![Value::Number(1.), Value::Number(2.)]),
            ),
        ]);
        for _ in 0..130 {
            geometry = object([
                ("type".into(), string("GeometryCollection")),
                ("geometries".into(), Value::Array(vec![geometry])),
            ]);
        }
        let topology = object([("objects".into(), object([("x".into(), geometry)]))]);
        assert!(matches!(
            super::super::topology::read(topology, &format, &mut Budget::new(100000, 1000)),
            Err(ReadError::Fatal(_))
        ));
        assert!(read_loaded(source, &format, &mut Budget::new(10000, 1000)).is_ok());
    }
}

#[cfg(test)]
mod csv_eof_tests {
    use super::*;
    #[test]
    fn quoted_eof_matches_recorded_csv_tsv_and_dsv_rows() {
        let cases = mcp_protocol_rust::json::parse(
            include_bytes!("../test/csv-eof-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = cases else { panic!() };
        for case in cases {
            let mut budget = Budget::new(100_000, 10000);
            let rows = read_data(
                &text(get(&case, "source")),
                get(&case, "format"),
                &mut budget,
            )
            .unwrap_or_else(|error| panic!("{}: {error}", text(get(&case, "source"))));
            let rows = Value::Array(
                rows.into_iter()
                    .map(|row| row.into_value(&mut budget, 0).unwrap())
                    .collect(),
            );
            assert_eq!(&rows, get(&case, "rows"), "{}", text(get(&case, "source")));
        }
        let format = object([("type".into(), string("csv"))]);
        assert!(read_data("x\n\"oops", &format, &mut Budget::new(1, 1000)).is_err());
        assert!(read_data("x,y\n\"oops", &format, &mut Budget::new(1000, 1)).is_err());
    }
}
