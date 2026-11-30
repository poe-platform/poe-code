use super::*;

pub(super) fn parse(input: &str) -> Result<Vec<JVal>, String> {
    let chars: Vec<_> = input.chars().collect();
    let mut index = 0;
    let mut values = Vec::new();
    while index < chars.len() {
        while index < chars.len() && chars[index].is_whitespace() {
            index += 1;
        }
        if index == chars.len() {
            break;
        }
        values.push(parse_json_value(&chars, &mut index, 1000, |token| {
            Some(JVal::Number(
                token.parse().ok()?,
                Some(std::sync::Arc::new(NumberText::Literal(token.into()))),
            ))
        })?);
    }
    Ok(values)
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
