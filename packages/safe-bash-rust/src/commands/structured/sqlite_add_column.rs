use super::{
    SQL_NULL, SqlColumnMetadata, SqlDatabase, SqlTable, apply_sql_row_affinity, eval_sql_predicate,
    eval_sql_row_value, find_matching_paren, parse_create_table_metadata, split_top_level_comma,
    sql_strict_type_error, synthesize_table_create_sql,
};

pub(super) fn add_column(
    tables: &SqlDatabase,
    name: &str,
    declaration: &str,
    foreign_keys_enabled: bool,
) -> Result<SqlTable, String> {
    let table = tables
        .tables
        .get(name)
        .ok_or_else(|| format!("Error: no such table: {name}\n"))?;
    if table.is_fts5 {
        return Err("Error: virtual tables may not be altered\n".to_string());
    }
    let strict = if table
        .metadata
        .iter()
        .any(|column| column.strict_type.is_some())
    {
        " STRICT"
    } else {
        ""
    };
    let (added, _, _) = parse_create_table_metadata(&format!(
        "CREATE TABLE added_column ({declaration}){strict}"
    ));
    if let Some(error) = sql_strict_type_error(name, &added) {
        return Err(format!(
            "Error: in prepare, error in table {name} after add column: {error}\n"
        ));
    }
    let column = added
        .columns
        .first()
        .ok_or_else(|| "Error: invalid column definition\n".to_string())?;
    if table
        .columns
        .iter()
        .any(|existing| existing.eq_ignore_ascii_case(column))
    {
        return Err(format!("Error: duplicate column name: {column}\n"));
    }
    if !added.primary_key_cols.is_empty() {
        return Err("Error: Cannot add a PRIMARY KEY column\n".to_string());
    }
    if !added.unique_indexes.is_empty() {
        return Err("Error: Cannot add a UNIQUE column\n".to_string());
    }
    let default = match added.defaults.get(&column.to_ascii_lowercase()) {
        Some(expression) => eval_sql_row_value(expression, &[], &[], &[], tables)?,
        None => SQL_NULL.to_string(),
    };
    if !table.rows.is_empty() {
        if !added.not_null_cols.is_empty() && added.generated.is_empty() && default == SQL_NULL {
            return Err(
                "Error: Cannot add a NOT NULL column with default value NULL\n".to_string(),
            );
        }
        if foreign_keys_enabled && !added.foreign_keys.is_empty() && default != SQL_NULL {
            return Err(
                "Error: Cannot add a REFERENCES column with non-NULL default value\n".to_string(),
            );
        }
    }

    // Keep the original declaration, including table constraints and type names.
    // New columns must precede table constraints in the exported CREATE statement.
    let create_sql = synthesize_table_create_sql(name, table);
    let open = create_sql
        .find('(')
        .ok_or_else(|| "Error: invalid table schema\n".to_string())?;
    let close = open
        + find_matching_paren(&create_sql[open..])
            .ok_or_else(|| "Error: invalid table schema\n".to_string())?;
    let mut definitions = split_top_level_comma(&create_sql[open + 1..close]);
    definitions.insert(table.columns.len(), declaration);
    let mut updated = table.clone();
    updated.create_sql = format!(
        "{}{}{}",
        &create_sql[..open + 1],
        definitions.join(", "),
        &create_sql[close..]
    );
    updated.imported_csv = false;
    updated
        .metadata
        .resize(table.columns.len(), SqlColumnMetadata::default());
    updated.columns.extend(added.columns);
    updated.metadata.extend(added.metadata);
    updated.defaults.extend(added.defaults);
    updated.not_null_cols.extend(added.not_null_cols);
    updated
        .not_null_replace_cols
        .extend(added.not_null_replace_cols);
    updated
        .check_exprs
        .extend(added.check_exprs.iter().cloned());
    updated.foreign_keys.extend(added.foreign_keys);
    updated.generated.extend(added.generated.clone());
    let rows = std::mem::take(&mut updated.rows);
    for mut row in rows {
        row.push(default.clone());
        for expression in added.generated.values() {
            row[table.columns.len()] = eval_sql_row_value(
                expression,
                &updated.columns,
                &updated.metadata,
                &row,
                tables,
            )?;
        }
        apply_sql_row_affinity(&mut row, &updated.metadata, &updated.columns, name)?;
        updated.check_not_null(&mut row, name, Some("ABORT"))?;
        for check in &added.check_exprs {
            if eval_sql_predicate(check, &updated.columns, &updated.metadata, &row, tables)?
                == Some(false)
            {
                return Err("Error: CHECK constraint failed\n".to_string());
            }
        }
        updated.rows.push(row);
    }
    Ok(updated)
}
