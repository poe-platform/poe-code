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
