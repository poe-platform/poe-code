use std::collections::{BTreeMap, BTreeSet};

use super::{
    SQL_TEMP_PREFIX, SqlDatabase, parse_create_table_metadata, resolve_sql_table_name,
    split_sql_stmts, sql_identifier_tokens, sql_value_text, strip_sql_comments,
};

pub(super) fn initialize(tables: &mut SqlDatabase<'_>) {
    tables.temp_schema_opened.set(true);
    let name = format!("{SQL_TEMP_PREFIX}sqlite_parameters");
    if tables
        .tables
        .contains_key(resolve_sql_table_name(tables, "temp.sqlite_parameters"))
    {
        return;
    }
    let (table, _, _) = parse_create_table_metadata(
        "CREATE TABLE sqlite_parameters(\n  key TEXT PRIMARY KEY,\n  value\n) WITHOUT ROWID",
    );
    tables.schema_order.push(("table".into(), name.clone()));
    tables.tables.insert(name, table);
}

pub(super) fn values(tables: &SqlDatabase<'_>) -> BTreeMap<String, String> {
    let Some(table) = tables
        .tables
        .get(resolve_sql_table_name(tables, "temp.sqlite_parameters"))
    else {
        return BTreeMap::new();
    };
    let Some(key) = table
        .columns
        .iter()
        .position(|name| name.eq_ignore_ascii_case("key"))
    else {
        return BTreeMap::new();
    };
    let Some(value) = table
        .columns
        .iter()
        .position(|name| name.eq_ignore_ascii_case("value"))
    else {
        return BTreeMap::new();
    };
    table
        .rows
        .iter()
        .map(|row| (sql_value_text(&row[key]).to_owned(), row[value].clone()))
        .collect()
}

// Sparse slots use SQLite's signed 32-bit ceiling, independent of build-specific limits.
const MAX_PARAMETER_INDEX: usize = i32::MAX as usize;

pub(super) fn bind(
    sql: &mut String,
    values: &BTreeMap<String, String>,
) -> Result<(BTreeMap<String, String>, BTreeSet<String>), String> {
    let tokens = sql_identifier_tokens(sql);
    let names: BTreeSet<_> = tokens.iter().map(|(_, _, name)| name.as_str()).collect();
    let mut largest_slot: usize = 0;
    let mut named_slots = BTreeMap::new();
    let mut slot_names = BTreeMap::new();
    let mut parameters = Vec::new();
    for (start, end, _) in &tokens {
        let token = &sql[*start..*end];
        if !token.starts_with(['@', ':', '$', '?']) {
            continue;
        }
        let slot = if let Some(number) = token.strip_prefix('?').filter(|n| !n.is_empty()) {
            number
                .parse::<usize>()
                .ok()
                .filter(|slot| (1..=MAX_PARAMETER_INDEX).contains(slot))
                .ok_or_else(|| {
                    format!(
                        "in prepare, variable number must be between ?1 and ?{MAX_PARAMETER_INDEX}"
                    )
                })?
        } else {
            named_slots
                .get(token)
                .copied()
                .unwrap_or(largest_slot.saturating_add(1))
        };
        if slot > MAX_PARAMETER_INDEX {
            return Err("in prepare, too many SQL variables".to_owned());
        }
        largest_slot = largest_slot.max(slot);
        if token != "?" {
            named_slots.insert(token.to_owned(), slot);
            slot_names.entry(slot).or_insert_with(|| token.to_owned());
        }
        parameters.push((*start, *end, slot));
    }
    let mut bindings = BTreeMap::new();
    let mut anonymous = BTreeSet::new();
    for (start, end, slot) in parameters.into_iter().rev() {
        let lookup = slot_names
            .get(&slot)
            .cloned()
            .unwrap_or_else(|| format!("?{slot}"));
        let token = if &sql[start..end] == "?" {
            // Each anonymous occurrence needs its own key through copied subqueries.
            let mut name = format!(":__sqlite_slot_{slot}");
            while names.contains(name.as_str()) {
                name.push('_');
            }
            sql.replace_range(start..end, &name);
            anonymous.insert(name.clone());
            name
        } else {
            sql[start..end].to_owned()
        };
        if let Some(value) = values.get(&lookup) {
            bindings.insert(token, value.clone());
        }
    }
    Ok((bindings, anonymous))
}

pub(super) fn label(expression: &str, anonymous: &BTreeSet<String>) -> String {
    let mut label = expression.to_owned();
    if !anonymous.is_empty() {
        for (start, end, _) in sql_identifier_tokens(expression).into_iter().rev() {
            if anonymous.contains(&expression[start..end]) {
                label.replace_range(start..end, "?");
            }
        }
    }
    label
}

// Match the VALUES(key, value) boundary used by SQLite parameter assignment,
// without executing SQL tails or modifying user tables.
pub(super) fn assignment_expression(value: &str) -> Result<String, String> {
    let wrapped = format!("({value})");
    let (statements, _) = split_sql_stmts(&wrapped);
    let statement = statements
        .first()
        .ok_or("invalid parameter assignment expression")?;
    let tokens = sql_identifier_tokens(statement);
    let mut depth = 0;
    for (index, (start, end, _)) in tokens.iter().enumerate() {
        match &statement[*start..*end] {
            "(" => depth += 1,
            ")" => {
                depth -= 1;
                if depth == 0 && index == tokens.len() - 1 {
                    return Ok(strip_sql_comments(&statement[1..*start]));
                }
                if depth <= 0 {
                    break;
                }
            }
            "," if depth == 1 => break,
            _ => {}
        }
    }
    Err("invalid parameter assignment expression".into())
}
