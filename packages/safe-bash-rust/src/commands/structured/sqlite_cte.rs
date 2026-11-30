use super::*;

#[derive(Clone)]
pub(super) enum Binding {
    Query { sql: String, columns: Vec<String> },
    Evaluating,
    Rows(Box<SqlTable>),
}

pub(super) fn parse(query: &str) -> Result<(BTreeMap<String, Binding>, &str), String> {
    let mut rest = query[4..].trim();
    if let Some((keyword, tail)) = sql_identifier(rest)
        && keyword.eq_ignore_ascii_case("RECURSIVE")
        && !rest.starts_with(['"', '\'', '`', '['])
    {
        rest = tail.trim();
    }
    let invalid = || "Error: invalid WITH statement\n".to_string();
    let mut bindings = BTreeMap::new();
    loop {
        let (name, tail) = sql_identifier(rest).ok_or_else(invalid)?;
        rest = tail.trim();
        let mut columns = Vec::new();
        if rest.starts_with('(') {
            let close = find_matching_paren(rest).ok_or_else(invalid)?;
            for column in split_top_level_comma(&rest[1..close]) {
                let (column, tail) = sql_identifier(column).ok_or_else(invalid)?;
                if !tail.trim().is_empty() {
                    return Err(invalid());
                }
                columns.push(column);
            }
            rest = rest[close + 1..].trim();
        }
        let (keyword, tail) = sql_identifier(rest).ok_or_else(invalid)?;
        if !keyword.eq_ignore_ascii_case("AS") {
            return Err(invalid());
        }
        rest = tail.trim();
        if let Some((keyword, tail)) = sql_identifier(rest) {
            if keyword.eq_ignore_ascii_case("NOT") {
                let (materialized, tail) = sql_identifier(tail).ok_or_else(invalid)?;
                if !materialized.eq_ignore_ascii_case("MATERIALIZED") {
                    return Err(invalid());
                }
                rest = tail.trim();
            } else if keyword.eq_ignore_ascii_case("MATERIALIZED") {
                rest = tail.trim();
            }
        }
        if !rest.starts_with('(') {
            return Err(invalid());
        }
        let close = find_matching_paren(rest).ok_or_else(invalid)?;
        let sql = rest[1..close].trim().to_string();
        if sql.is_empty() {
            return Err(invalid());
        }
        let key = name.to_ascii_lowercase();
        if bindings
            .insert(key, Binding::Query { sql, columns })
            .is_some()
        {
            return Err(format!("Error: duplicate WITH table name: {name}\n"));
        }
        rest = rest[close + 1..].trim();
        if let Some(tail) = rest.strip_prefix(',') {
            rest = tail.trim();
        } else {
            break;
        }
    }
    if rest.is_empty() {
        return Err(invalid());
    }
    Ok((bindings, rest))
}

fn table(
    query: &str,
    tables: &SqlDatabase,
    views: &BTreeMap<String, String>,
) -> Result<SqlTable, String> {
    let result = eval_sql_select(query, tables, views)?;
    Ok(SqlTable {
        columns: result.columns,
        metadata: result.metadata,
        rows: result.rows,
        ..SqlTable::default()
    })
}

pub(super) fn resolve(
    name: &str,
    tables: &SqlDatabase,
    views: &BTreeMap<String, String>,
) -> Result<Option<SqlTable>, String> {
    let key = name.to_ascii_lowercase();
    let Some((level, binding)) = tables
        .cte_scopes
        .iter()
        .enumerate()
        .rev()
        .find_map(|(level, scope)| scope.get(&key).map(|binding| (level, binding)))
    else {
        return Ok(None);
    };
    let circular = format!("Error: circular reference: {name}\n");
    let (query, columns) = match binding {
        Binding::Rows(table) => return Ok(Some((**table).clone())),
        Binding::Evaluating => return Err(circular),
        Binding::Query { sql, columns } => (sql, columns),
    };
    let mut scoped = tables.clone();
    scoped.cte_scopes.truncate(level + 1);
    scoped.cte_scopes[level].insert(key.clone(), Binding::Evaluating);
    let result = table(query, &scoped, views);
    let mut result = match result {
        Ok(result) => result,
        Err(error) if error.eq_ignore_ascii_case(&circular) => {
            let tokens = sql_identifier_tokens(query);
            let mut depth = 0;
            let mut split = None;
            let mut limit_clause = None;
            for (index, (start, end, _)) in tokens.iter().enumerate() {
                match &query[*start..*end] {
                    "(" => depth += 1,
                    ")" => depth -= 1,
                    word if depth == 0 && split.is_none() && word.eq_ignore_ascii_case("UNION") => {
                        let all = tokens.get(index + 1).is_some_and(|(start, end, _)| {
                            query[*start..*end].eq_ignore_ascii_case("ALL")
                        });
                        split = Some((*start, if all { tokens[index + 1].1 } else { *end }, all));
                    }
                    word if depth == 0 && split.is_some() && word.eq_ignore_ascii_case("LIMIT") => {
                        limit_clause = Some((*start, *end));
                    }
                    _ => {}
                }
            }
            let Some((start, end, all)) = split else {
                return Err(error);
            };
            let recursive_query =
                query[end..limit_clause.map_or(query.len(), |(start, _)| start)].trim();
            let (limit, offset) = limit_clause
                .filter(|_| !tables.preparing)
                .map(|(_, end)| parse_sql_limit(&query[end..], &scoped))
                .transpose()?
                .unwrap_or((usize::MAX, 0));
            // OFFSET rows still feed recursion and UNION's duplicate detection.
            let allowance = if limit == 0 {
                0
            } else {
                limit.saturating_add(offset)
            };
            let mut result = table(query[..start].trim(), &scoped, views)?;
            if !columns.is_empty() {
                if columns.len() != result.columns.len() {
                    return Err(format!(
                        "Error: table {name} has {} values for {} columns\n",
                        result.columns.len(),
                        columns.len()
                    ));
                }
                result.columns = columns.clone();
            }
            result.columns = sql_derived_column_names(result.columns);
            if !all {
                let mut seen = BTreeSet::new();
                result.rows.retain(|row| seen.insert(row.clone()));
            }
            result.rows.truncate(allowance);
            let mut frontier = result.rows.clone();
            for iteration in 0..=256 {
                let done =
                    !tables.preparing && (frontier.is_empty() || result.rows.len() >= allowance);
                if done && iteration > 0 {
                    break;
                }
                // Even LIMIT 0 must validate the recursive term's schema, without
                // executing expressions after the result allowance is exhausted.
                scoped.preparing = tables.preparing || done;
                if iteration == 256 {
                    return Err("Error: recursive CTE iteration limit exceeded\n".to_string());
                }
                scoped.cte_scopes[level].insert(
                    key.clone(),
                    Binding::Rows(Box::new(SqlTable {
                        columns: result.columns.clone(),
                        metadata: result.metadata.clone(),
                        rows: if scoped.preparing {
                            Vec::new()
                        } else {
                            frontier
                        },
                        ..SqlTable::default()
                    })),
                );
                let next = table(recursive_query, &scoped, views)?;
                if next.columns.len() != result.columns.len() {
                    return Err("Error: SELECTs to the left and right of UNION do not have the same number of result columns\n".to_string());
                }
                if scoped.preparing {
                    break;
                }
                frontier = Vec::new();
                for row in next.rows {
                    if all || !result.rows.contains(&row) {
                        result.rows.push(row.clone());
                        frontier.push(row);
                        if result.rows.len() >= allowance {
                            break;
                        }
                    }
                }
            }
            result.rows = result.rows.into_iter().skip(offset).take(limit).collect();
            result
        }
        Err(error) => return Err(error),
    };
    if !columns.is_empty() {
        if columns.len() != result.columns.len() {
            return Err(format!(
                "Error: table {name} has {} values for {} columns\n",
                result.columns.len(),
                columns.len()
            ));
        }
        result.columns = columns.clone();
    }
    result.columns = sql_derived_column_names(result.columns);
    Ok(Some(result))
}
