use super::*;

pub(super) fn table(
    source: &str,
    left: Option<SqlTable>,
    tables: &SqlDatabase,
) -> Result<SqlTable, String> {
    let open = source.find('(').ok_or("Error: incomplete input\n")?;
    let close = open + find_matching_paren(&source[open..]).ok_or("Error: incomplete input\n")?;
    let args = if source[open + 1..close].trim().is_empty() {
        Vec::new()
    } else {
        split_top_level_comma(&source[open + 1..close])
    };
    let recursive = source[..open].trim().eq_ignore_ascii_case("json_tree");
    let aliases = sql_identifier_tokens(source[close + 1..].trim());
    let alias = aliases
        .first()
        .and_then(|token| {
            if token.2.eq_ignore_ascii_case("AS") {
                aliases.get(1)
            } else {
                Some(token)
            }
        })
        .map_or(if recursive { "json_tree" } else { "json_each" }, |token| {
            token.2.as_str()
        });
    let left = left.unwrap_or_else(|| SqlTable {
        rows: vec![Vec::new()],
        ..SqlTable::default()
    });
    let mut rows = Vec::new();
    if !tables.preparing {
        for row in &left.rows {
            let document = args
                .first()
                .map(|arg| eval_sql_row_expr(arg, &left.columns, &left.metadata, row, tables))
                .transpose()?
                .unwrap_or_else(|| SQL_NULL.to_string());
            if document == SQL_NULL {
                continue;
            }
            let document = parse_single_json_strict(sql_value_text(&document))
                .map_err(|_| "Error: stepping, malformed JSON\n".to_string())?;
            let root = args
                .get(1)
                .map(|arg| eval_sql_row_expr(arg, &left.columns, &left.metadata, row, tables))
                .transpose()?
                .unwrap_or_else(|| "$".to_string());
            if root == SQL_NULL {
                continue;
            }
            let Some(segments) = parse_sql_json_path(sql_value_text(&root), &document) else {
                continue;
            };
            let Some(target) = get_sql_json_path(&document, &segments) else {
                continue;
            };
            let mut root_key = SQL_NULL.to_string();
            let mut parent_path = root.clone();
            if recursive && !segments.is_empty() {
                root_key = match segments.last().unwrap() {
                    JVal::Str(key) => sql_text_value(key),
                    value => value.to_raw_string(true, false),
                };
                let bytes = root.as_bytes();
                let mut parent_end = 0;
                let mut index = 1;
                while index < bytes.len() {
                    if matches!(bytes[index], b'.' | b'[') {
                        parent_end = index;
                    }
                    if bytes[index] == b'.' && bytes.get(index + 1) == Some(&b'"') {
                        index += 2;
                        while index < bytes.len() && bytes[index] != b'"' {
                            index += if bytes[index] == b'\\' { 2 } else { 1 };
                        }
                    }
                    index += 1;
                }
                parent_path = root[..parent_end].to_string();
            }
            let mut id = 0usize;
            let mut pending = vec![(
                target,
                root_key,
                None::<usize>,
                root.clone(),
                parent_path,
                true,
            )];
            while let Some((node, key, parent, fullkey, path, root_row)) = pending.pop() {
                let emit =
                    recursive || !root_row || !matches!(node, JVal::Array(_) | JVal::Object(_));
                if emit {
                    let (kind, value, container) = match node {
                        JVal::Null => ("null", SQL_NULL.to_string(), false),
                        JVal::Bool(value) => (
                            if *value { "true" } else { "false" },
                            u8::from(*value).to_string(),
                            false,
                        ),
                        JVal::Str(value) => ("text", sql_text_value(value), false),
                        JVal::Number(number, _) => {
                            let text = node.to_raw_string(true, false);
                            if let Ok(integer) = text.parse::<i64>() {
                                ("integer", integer.to_string(), false)
                            } else {
                                (
                                    "real",
                                    if number.fract() == 0.0 {
                                        format!("{number:.1}")
                                    } else {
                                        number.to_string()
                                    },
                                    false,
                                )
                            }
                        }
                        JVal::Array(_) => ("array", node.to_json_string(true, false, 0), true),
                        JVal::Object(_) => ("object", node.to_json_string(true, false, 0), true),
                    };
                    let atom = if container {
                        SQL_NULL.to_string()
                    } else {
                        value.clone()
                    };
                    id += 1;
                    let mut result = row.clone();
                    result.extend([
                        key,
                        value,
                        kind.to_string(),
                        atom,
                        id.to_string(),
                        parent.map_or_else(|| SQL_NULL.to_string(), |id| id.to_string()),
                        fullkey.clone(),
                        path,
                    ]);
                    rows.push(result);
                }
                if recursive || root_row {
                    let parent = if recursive { Some(id) } else { None };
                    match node {
                        JVal::Array(items) => {
                            for (index, value) in items.iter().enumerate().rev() {
                                pending.push((
                                    value,
                                    index.to_string(),
                                    parent,
                                    format!("{fullkey}[{index}]"),
                                    fullkey.clone(),
                                    false,
                                ));
                            }
                        }
                        JVal::Object(entries) => {
                            for (key, value) in entries.iter().rev() {
                                let label = if !key.is_empty()
                                    && key.chars().enumerate().all(|(index, c)| {
                                        c.is_ascii_alphabetic() || index > 0 && c.is_ascii_digit()
                                    }) {
                                    key.clone()
                                } else {
                                    JVal::Str(key.clone()).to_json_string(true, false, 0)
                                };
                                pending.push((
                                    value,
                                    sql_text_value(key),
                                    parent,
                                    format!("{fullkey}.{label}"),
                                    fullkey.clone(),
                                    false,
                                ));
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let mut column_labels = left.column_labels().to_vec();
    let mut columns = left.columns;
    for name in [
        "key", "value", "type", "atom", "id", "parent", "fullkey", "path",
    ] {
        columns.push(format!("{alias}.{name}"));
        column_labels.push(name.to_string());
    }
    Ok(SqlTable {
        columns,
        column_labels,
        hidden_star_columns: left.hidden_star_columns,
        metadata: left.metadata,
        rows,
        imported_csv: left.imported_csv,
        ..SqlTable::default()
    })
}
