use super::*;

// Resolve the destination rather than the statement's verb: readonly applies to
// main, while temp objects (including names shadowing main) remain writable.
pub(super) fn temporary_write(
    sql: &str,
    tables: &SqlDatabase,
    views: &BTreeMap<String, String>,
    active: &mut BTreeSet<String>,
) -> bool {
    let tokens = sql_identifier_tokens(sql);
    let word = |i: usize| {
        tokens
            .get(i)
            .map_or("", |(start, end, _)| &sql[*start..*end])
    };
    let value = |i: usize| tokens.get(i).map_or("", |(_, _, name)| name.as_str());
    let mut depth = 0usize;
    let Some(mut i) = (0..tokens.len()).find(|&i| {
        match word(i) {
            "(" => depth += 1,
            ")" => depth = depth.saturating_sub(1),
            _ => {
                return depth == 0
                    && matches!(
                        word(i).to_ascii_uppercase().as_str(),
                        "CREATE"
                            | "DROP"
                            | "ALTER"
                            | "INSERT"
                            | "REPLACE"
                            | "UPDATE"
                            | "DELETE"
                            | "PRAGMA"
                            | "VACUUM"
                            | "REINDEX"
                            | "ANALYZE"
                            | "SELECT"
                            | "VALUES"
                            | "EXPLAIN"
                    );
            }
        }
        false
    }) else {
        return false;
    };
    let operation = word(i).to_ascii_uppercase();
    i += 1;
    if matches!(operation.as_str(), "SELECT" | "VALUES" | "EXPLAIN") {
        return true;
    }
    let mut kind = String::new();
    let mut temporary = false;
    match operation.as_str() {
        "CREATE" => {
            if matches!(word(i).to_ascii_uppercase().as_str(), "TEMP" | "TEMPORARY") {
                temporary = true;
                i += 1;
            }
            if matches!(word(i).to_ascii_uppercase().as_str(), "UNIQUE" | "VIRTUAL") {
                i += 1;
            }
            kind = word(i).to_ascii_uppercase();
            i += 1;
            if word(i).eq_ignore_ascii_case("IF") {
                i += 3;
            }
        }
        "DROP" | "ALTER" => {
            kind = word(i).to_ascii_uppercase();
            i += 1;
            if word(i).eq_ignore_ascii_case("IF") {
                i += 2;
            }
        }
        "INSERT" | "REPLACE" | "UPDATE" | "DELETE" => {
            if word(i).eq_ignore_ascii_case("OR") {
                i += 2;
            }
            if matches!(word(i).to_ascii_uppercase().as_str(), "INTO" | "FROM") {
                i += 1;
            }
        }
        _ => return false,
    }
    let mut name = value(i);
    i += 1;
    let schema = if word(i) == "." {
        let schema = name;
        name = value(i + 1);
        i += 2;
        Some(schema)
    } else {
        None
    };
    if schema.is_some_and(|schema| !schema.eq_ignore_ascii_case("temp")) {
        return false;
    }
    if operation == "CREATE" {
        if temporary || schema.is_some() {
            return true;
        }
        if !matches!(kind.as_str(), "INDEX" | "TRIGGER") {
            return false;
        }
        while i < tokens.len() && !word(i).eq_ignore_ascii_case("ON") {
            i += 1;
        }
        i += 1;
        name = value(i);
        if word(i + 1) == "." {
            if !name.eq_ignore_ascii_case("temp") {
                return false;
            }
            name = value(i + 2);
        }
        let key = format!("{SQL_TEMP_PREFIX}{name}");
        return tables
            .tables
            .keys()
            .any(|candidate| candidate.eq_ignore_ascii_case(&key));
    }
    let key = format!("{SQL_TEMP_PREFIX}{name}");
    let exists = match kind.as_str() {
        "INDEX" => tables.tables.iter().any(|(table, definition)| {
            table.starts_with(SQL_TEMP_PREFIX)
                && definition
                    .index_sql
                    .keys()
                    .any(|index| index.eq_ignore_ascii_case(name))
        }),
        "TRIGGER" => tables
            .triggers
            .iter()
            .any(|trigger| trigger.temporary && trigger.name.eq_ignore_ascii_case(name)),
        _ => tables
            .tables
            .keys()
            .chain(views.keys())
            .any(|candidate| candidate.eq_ignore_ascii_case(&key)),
    };
    if !exists {
        return schema.is_some();
    }
    if !kind.is_empty() {
        return true;
    }
    let event = match operation.as_str() {
        "UPDATE" => SqlTriggerOp::Update,
        "DELETE" => SqlTriggerOp::Delete,
        _ => SqlTriggerOp::Insert,
    };
    let upsert = event == SqlTriggerOp::Insert
        && (0..tokens.len()).any(|i| {
            word(i).eq_ignore_ascii_case("DO") && word(i + 1).eq_ignore_ascii_case("UPDATE")
        });
    // SQLite prepares trigger writes before changing any rows. Check these even
    // when a trigger's WHEN clause would be false, and break recursive cycles.
    for trigger in &tables.triggers {
        if (trigger.op != event && !(upsert && trigger.op == SqlTriggerOp::Update))
            || !trigger.table.eq_ignore_ascii_case(&key)
            || !active.insert(trigger.name.clone())
        {
            continue;
        }
        if !split_sql_stmts(&trigger.body)
            .0
            .iter()
            .all(|statement| temporary_write(statement, tables, views, active))
        {
            return false;
        }
        active.remove(&trigger.name);
    }
    true
}
