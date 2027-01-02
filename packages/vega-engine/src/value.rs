use crate::Budget;
pub use mcp_protocol_rust::json::Value;

// Prepay copying, serialization and coercion of owned JSON values. Text can
// expand UTF-16 escapes and nested array coercion can copy each ancestor's
// output, so charge the depth-weighted bound before performing either action.
pub(crate) fn work(value: &Value, budget: &mut Budget, depth: usize) -> Result<(), String> {
    budget.charge(1)?;
    if depth > 128 {
        return Err("Value nesting limit exceeded".into());
    }
    let weight = depth + 1;
    match value {
        Value::String(value) => {
            budget.charge(value.len().saturating_mul(6).saturating_mul(weight))?
        }
        Value::Number(_) => budget.charge(327 * weight)?,
        Value::Null | Value::Bool(_) => budget.charge(5 * weight)?,
        Value::Array(values) => {
            budget.items(values.len())?;
            budget.charge(values.len().saturating_mul(weight))?;
            for value in values {
                work(value, budget, depth + 1)?;
            }
        }
        Value::Object(values) => {
            budget.items(values.len())?;
            budget.charge(values.len())?;
            for (key, value) in values {
                budget.charge(key.len().saturating_mul(6))?;
                work(value, budget, depth + 1)?;
            }
        }
    }
    Ok(())
}

pub fn string(value: &str) -> Value {
    Value::String(value.encode_utf16().collect())
}

pub fn object(properties: impl IntoIterator<Item = (String, Value)>) -> Value {
    Value::Object(
        properties
            .into_iter()
            .map(|(key, value)| (key.encode_utf16().collect(), value))
            .collect(),
    )
}

pub fn text(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) if value.is_nan() => "NaN".into(),
        Value::Number(value) if *value == f64::INFINITY => "Infinity".into(),
        Value::Number(value) if *value == f64::NEG_INFINITY => "-Infinity".into(),
        Value::Number(value) if *value == 0. => "0".into(),
        Value::Number(value) if !(1e-6..1e21).contains(&value.abs()) => {
            let mut result = format!("{value:e}");
            let exponent = result.find('e').unwrap() + 1;
            if result.as_bytes()[exponent] != b'-' {
                result.insert(exponent, '+');
            }
            result
        }
        Value::Number(value) => {
            let result = value.to_string();
            if let Some(dot) = result.find('.') {
                // Keep shortest precision, but round decimal ties to even like JavaScript.
                let precision = result.len() - dot - 1;
                format!("{value:.precision$}")
            } else {
                result
            }
        }
        Value::String(value) => String::from_utf16_lossy(value),
        Value::Array(values) => values
            .iter()
            .map(|v| {
                if matches!(v, Value::Null) {
                    String::new()
                } else {
                    text(v)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

pub fn number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.,
        Value::Number(value) => *value,
        Value::Bool(value) => u8::from(*value) as f64,
        Value::String(_) | Value::Array(_) => {
            let source = text(value);
            let source = source.trim();
            if source.is_empty() {
                return 0.;
            }
            for (prefix, radix) in [
                ("0x", 16),
                ("0X", 16),
                ("0b", 2),
                ("0B", 2),
                ("0o", 8),
                ("0O", 8),
            ] {
                if let Some(digits) = source.strip_prefix(prefix) {
                    return u64::from_str_radix(digits, radix)
                        .map(|v| v as f64)
                        .unwrap_or(f64::NAN);
                }
            }
            source.parse().unwrap_or(f64::NAN)
        }
        Value::Object(_) => f64::NAN,
    }
}

pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => *value != 0. && !value.is_nan(),
        Value::String(value) => !value.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

pub(crate) fn field_keys(path: &str) -> Vec<String> {
    let mut keys = Vec::new();
    let mut key = String::new();
    let mut escaped = false;
    let mut quote = None;
    for ch in path.chars() {
        if escaped {
            key.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                key.push(ch);
            }
            continue;
        }
        match ch {
            '\'' | '"' if key.is_empty() => quote = Some(ch),
            '.' | '[' | ']' => {
                if !key.is_empty() {
                    keys.push(std::mem::take(&mut key));
                }
            }
            _ => key.push(ch),
        }
    }
    if !key.is_empty() {
        keys.push(key);
    }
    keys
}

pub fn field(value: &Value, path: &str) -> Value {
    let keys = field_keys(path);
    let mut result = value;
    for key in keys {
        result = match result {
            Value::Array(values) => key.parse::<usize>().ok().and_then(|i| values.get(i)),
            _ => result.get(&key),
        }
        .unwrap_or(&Value::Null);
    }
    result.clone()
}

pub fn set_field(value: &mut Value, key: &str, replacement: Value) -> Result<(), String> {
    let Value::Object(properties) = value else {
        return Err("Expected a data object".into());
    };
    let name: Vec<u16> = key.encode_utf16().collect();
    if let Some((_, value)) = properties.iter_mut().find(|(k, _)| *k == name) {
        *value = replacement;
    } else {
        properties.push((name, replacement));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn number_text_matches_recorded_javascript_notation_boundaries() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/number-text-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let bits = u64::from_str_radix(&text(case.get("bits").unwrap()), 16).unwrap();
            let actual = text(&Value::Number(f64::from_bits(bits)));
            let expected = text(case.get("expected").unwrap());
            if actual != expected {
                failures.push(format!("{bits:016x}: {actual:?} != {expected:?}"));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
    #[test]
    fn javascript_scalar_and_array_coercion() {
        assert_eq!(text(&Value::Null), "null");
        assert_eq!(number(&Value::Null), 0.);
        assert_eq!(number(&string("  2.5 ")), 2.5);
        assert_eq!(number(&string("")), 0.);
        assert_eq!(
            text(&Value::Array(vec![
                Value::Null,
                string("a"),
                Value::Number(2.)
            ])),
            ",a,2"
        );
        assert!(!truthy(&Value::Number(f64::NAN)));
        assert!(truthy(&Value::Array(vec![])));
    }
    #[test]
    fn nested_and_escaped_field_access() {
        let row = object([
            ("a".into(), object([("b".into(), Value::Number(4.))])),
            ("a.b".into(), Value::Number(9.)),
        ]);
        assert_eq!(field(&row, "a.b"), Value::Number(4.));
        assert_eq!(field(&row, "a\\.b"), Value::Number(9.));
    }
}
