use super::*;

pub(super) fn render(
    parts: &[String],
    tables: &SqlDatabase,
    views: &BTreeMap<String, String>,
) -> Result<String, String> {
    let (mut data_only, mut preserve_rowids, mut nosys, mut newlines) =
        (false, false, false, false);
    let mut patterns = Vec::new();
    for part in &parts[1..] {
        if let Some(option) = part.strip_prefix("--").or_else(|| part.strip_prefix('-')) {
            match option {
                "data-only" => data_only = true,
                "preserve-rowids" => preserve_rowids = true,
                "nosys" => nosys = true,
                "newlines" => newlines = true,
                _ => return Err(format!("Error: unknown option: {part}\n")),
            }
        } else {
            patterns.push(part);
        }
    }
    let selected = |name: &str| {
        !(nosys && name.to_ascii_lowercase().starts_with("sqlite_"))
            && (patterns.is_empty()
                || patterns
                    .iter()
                    .any(|pattern| sql_like_match(name, pattern, None)))
    };
    let mut output = if data_only {
        String::new()
    } else {
        String::from("PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n")
    };
    for (name, table) in &tables.tables {
        if name.starts_with(SQL_TEMP_PREFIX)
            || (name.starts_with("sqlite_") && name != "sqlite_stat1")
            || !selected(name)
        {
            continue;
        }
        if !data_only {
            if name == "sqlite_stat1" {
                output.push_str("ANALYZE sqlite_schema;\n");
            } else {
                output.push_str(&synthesize_table_create_sql(name, table));
                output.push_str(";\n");
            }
        }
        let writable_columns: Vec<_> = table
            .columns
            .iter()
            .enumerate()
            .filter(|(_, name)| !table.generated.contains_key(&name.to_ascii_lowercase()))
            .collect();
        let tokens = sql_identifier_tokens(&table.create_sql);
        let without_rowid = tokens.windows(2).any(|pair| {
            table.create_sql[pair[0].0..pair[0].1].eq_ignore_ascii_case("WITHOUT")
                && table.create_sql[pair[1].0..pair[1].1].eq_ignore_ascii_case("ROWID")
        });
        let rowid = if preserve_rowids && !without_rowid {
            ["rowid", "_rowid_", "oid"].into_iter().find(|alias| {
                !table
                    .columns
                    .iter()
                    .any(|column| column.eq_ignore_ascii_case(alias))
            })
        } else {
            None
        };
        let primary_key_rowid =
            rowid.and_then(|_| parse_create_table_metadata(&table.create_sql).1);
        let column_list = rowid
            .into_iter()
            .chain(writable_columns.iter().map(|(_, name)| name.as_str()))
            .map(|name| format!("\"{}\"", name.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(", ");
        for (position, row) in table.rows.iter().enumerate() {
            let mut values = Vec::new();
            if rowid.is_some() {
                values.push(
                    primary_key_rowid
                        .map(|column| row[column].clone())
                        .unwrap_or_else(|| {
                            table
                                .rowids
                                .get(position)
                                .copied()
                                .unwrap_or((position + 1) as i64)
                                .to_string()
                        }),
                );
            }
            values.extend(writable_columns.iter().map(|(column, _)| {
                let value = &row[*column];
                if value == SQL_NULL {
                    "NULL".to_string()
                } else if let Some(hex) = value.strip_prefix(SQL_BLOB_PREFIX) {
                    format!("X'{hex}'")
                } else if !table.imported_csv
                    && let Ok(number) = value.parse::<f64>()
                {
                    if number == f64::INFINITY {
                        "9.0e+999".to_string()
                    } else if number == f64::NEG_INFINITY {
                        "-9.0e+999".to_string()
                    } else {
                        value.clone()
                    }
                } else {
                    quote_text(sql_output_text(value), newlines)
                }
            }));
            output.push_str(&format!(
                "INSERT INTO \"{}\" ({column_list}) VALUES ({});\n",
                name.replace('"', "\"\""),
                values.join(", ")
            ));
        }
    }
    // Schema objects follow all rows so restoring data does not fire triggers.
    if !data_only {
        for (name, table) in &tables.tables {
            if !name.starts_with(SQL_TEMP_PREFIX) {
                for (name, sql) in &table.index_sql {
                    if selected(name) {
                        output.push_str(sql.trim_end_matches(';'));
                        output.push_str(";\n");
                    }
                }
            }
        }
        for (name, sql) in views {
            if !name.starts_with(SQL_TEMP_PREFIX) && selected(name) {
                output.push_str(sql.trim_end_matches(';'));
                output.push_str(";\n");
            }
        }
        for trigger in &tables.triggers {
            if !trigger.temporary
                && !trigger.table.starts_with(SQL_TEMP_PREFIX)
                && selected(&trigger.name)
            {
                output.push_str(&sql_trigger_create_statement(trigger));
                output.push_str(";\n");
            }
        }
        output.push_str("COMMIT;\n");
    }
    Ok(output)
}

fn quote_text(text: &str, newlines: bool) -> String {
    let mut literal = text.replace('\'', "''");
    let mut escapes = Vec::new();
    if !newlines {
        for (character, preferred, fallback) in [('\n', "\\n", "\\012"), ('\r', "\\r", "\\015")] {
            if !text.contains(character) {
                continue;
            }
            let mut marker = preferred.to_string();
            if text.contains(&marker) {
                marker = fallback.to_string();
                let mut index = 0;
                while text.contains(&marker) {
                    marker = format!("({preferred}{index})");
                    index += 1;
                }
            }
            literal = literal.replace(character, &marker);
            escapes.push((character, marker));
        }
    }
    let mut output = format!("'{}'", literal);
    for (character, marker) in escapes.into_iter().rev() {
        output = format!("replace({output},'{marker}',char({}))", character as u32);
    }
    output
}
