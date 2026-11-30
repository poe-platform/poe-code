use super::*;

pub(super) fn evaluate(document: &str, operand: &str, json_result: bool) -> Result<String, String> {
    if document == SQL_NULL || operand == SQL_NULL {
        return Ok(SQL_NULL.to_string());
    }
    let Some(document) = sqlite_json::parse(sql_value_text(document))?.pop() else {
        return Ok(SQL_NULL.to_string());
    };
    let found = if let Ok(index) = operand.parse::<i64>() {
        match &document {
            JVal::Array(items) => {
                let index = if index < 0 {
                    usize::try_from(index.unsigned_abs())
                        .ok()
                        .and_then(|index| items.len().checked_sub(index))
                } else {
                    usize::try_from(index).ok()
                };
                index.and_then(|index| items.get(index))
            }
            _ => None,
        }
    } else {
        let label = sql_value_text(operand);
        if label.starts_with('$') {
            parse_sql_json_path(label, &document, false)?
                .and_then(|segments| get_sql_json_path(&document, &segments))
        } else if let JVal::Object(entries) = &document {
            entries
                .iter()
                .find(|(key, _)| key == label)
                .map(|(_, value)| value)
        } else {
            None
        }
    };
    let Some(found) = found else {
        return Ok(SQL_NULL.to_string());
    };
    if json_result {
        return Ok(sql_text_value(&found.to_json_string(true, false, 0)));
    }
    Ok(match found {
        JVal::Null => SQL_NULL.to_string(),
        JVal::Number(_, _) => sqlite_json::number_value(found),
        JVal::Bool(value) => i32::from(*value).to_string(),
        JVal::Str(value) => sql_text_value(value),
        _ => sql_text_value(&found.to_json_string(true, false, 0)),
    })
}
