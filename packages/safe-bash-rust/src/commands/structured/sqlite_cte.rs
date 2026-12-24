use super::*;
use std::collections::VecDeque;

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

// A recursive term reading only its current row can keep its SELECT setup.
// Expressions still use the ordinary evaluator; queries that can read other
// rows or change result cardinality keep the full SELECT path.
struct RowStep<'a> {
    columns: Vec<String>,
    expressions: Vec<(&'a str, Option<usize>)>,
    predicate: Option<&'a str>,
}

impl<'a> RowStep<'a> {
    fn prepare(query: &'a str, name: &str, columns: &[String]) -> Option<Self> {
        let tokens = sql_identifier_tokens(query);
        let (start, end, _) = tokens.first()?;
        if *start != 0 || !query[*start..*end].eq_ignore_ascii_case("SELECT") {
            return None;
        }
        // Do not cache subqueries, window/aggregate projections, set operations,
        // or CAST's SELECT-specific numeric-column handling.
        for (start, end, _) in tokens.iter().skip(1) {
            if [
                "SELECT",
                "WITH",
                "VALUES",
                "UNION",
                "INTERSECT",
                "EXCEPT",
                "GROUP",
                "HAVING",
                "ORDER",
                "LIMIT",
                "WINDOW",
                "OVER",
                "DISTINCT",
                "ALL",
                "CAST",
            ]
            .iter()
            .any(|keyword| query[*start..*end].eq_ignore_ascii_case(keyword))
            {
                return None;
            }
        }
        let (from, from_end) = sql_from_clause(query)?;
        let select = query[*end..from].trim();
        if has_top_level_aggregate(select) || select.to_ascii_uppercase().contains(" OVER") {
            return None;
        }
        let mut depth = 0;
        let mut predicate = None;
        let mut table_end = query.len();
        for (start, end, _) in &tokens {
            match &query[*start..*end] {
                "(" => depth += 1,
                ")" => depth -= 1,
                word if depth == 0 && word.eq_ignore_ascii_case("WHERE") => {
                    table_end = *start;
                    predicate = Some(query[*end..].trim());
                    break;
                }
                _ => {}
            }
        }
        let (source, tail) = sql_identifier(query[from_end..table_end].trim())?;
        if !source.eq_ignore_ascii_case(name) {
            return None;
        }
        let qualifier = if tail.trim().is_empty() {
            source
        } else {
            let (alias, tail) = sql_identifier(tail)?;
            let (alias, tail) = if alias.eq_ignore_ascii_case("AS") {
                sql_identifier(tail)?
            } else {
                (alias, tail)
            };
            if !tail.trim().is_empty() {
                return None;
            }
            alias
        };
        let expressions: Vec<_> = split_sql_projection(select)
            .into_iter()
            .map(|item| {
                split_sql_projection_alias(item.trim())
                    .map_or(item.trim(), |(expression, _)| expression)
            })
            .collect();
        if expressions.iter().any(|expr| expr.ends_with('*')) {
            return None;
        }
        let columns: Vec<_> = columns
            .iter()
            .map(|column| format!("{qualifier}.{column}"))
            .collect();
        let expressions = expressions
            .into_iter()
            .map(|expression| {
                let column = if !expression.contains(['(', '|', '+', '-', '*', '/', '%'])
                    && !expression.starts_with(['\'', '@', ':', '$', '?'])
                {
                    find_sql_col(&columns, expression)
                } else {
                    None
                };
                (expression, column)
            })
            .collect();
        Some(Self {
            columns,
            expressions,
            predicate,
        })
    }

    fn evaluate(
        &self,
        row: &[String],
        metadata: &[SqlColumnMetadata],
        tables: &SqlDatabase,
    ) -> Result<Vec<Vec<String>>, String> {
        if let Some(predicate) = self.predicate
            && !eval_sql_where(predicate, &self.columns, metadata, row, tables)?
        {
            return Ok(Vec::new());
        }
        let values = self
            .expressions
            .iter()
            .map(|(expression, column)| match column {
                Some(index) => Ok(row.get(*index).cloned().unwrap_or_default()),
                None => eval_sql_row_value(expression, &self.columns, metadata, row, tables),
            })
            .collect::<Result<_, _>>()?;
        Ok(vec![values])
    }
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
            let mut order_clause = None;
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
                    word if depth == 0 && split.is_some() && word.eq_ignore_ascii_case("ORDER") => {
                        if let Some((by_start, by_end, _)) = tokens.get(index + 1)
                            && query[*by_start..*by_end].eq_ignore_ascii_case("BY")
                        {
                            order_clause = Some((*start, *by_end));
                        }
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
            let recursive_end = order_clause
                .or(limit_clause)
                .map_or(query.len(), |(start, _)| start);
            let recursive_query = query[end..recursive_end].trim();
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
            // Prepare once even when LIMIT 0 or an empty seed prevents expansion.
            scoped.preparing = true;
            scoped.cte_scopes[level].insert(
                key.clone(),
                Binding::Rows(Box::new(SqlTable {
                    columns: result.columns.clone(),
                    metadata: result.metadata.clone(),
                    ..SqlTable::default()
                })),
            );
            let prepared = table(recursive_query, &scoped, views)?;
            if prepared.columns.len() != result.columns.len() {
                return Err("Error: SELECTs to the left and right of UNION do not have the same number of result columns\n".to_string());
            }
            let mut order_keys = Vec::new();
            if let Some((_, start)) = order_clause {
                let end = limit_clause.map_or(query.len(), |(start, _)| start);
                for term in split_top_level_comma(&query[start..end]) {
                    let (expr, desc, nulls_first) = parse_sql_order_term(term);
                    let index = if let Ok(position) = expr.parse::<usize>() {
                        position
                            .checked_sub(1)
                            .filter(|index| *index < result.columns.len())
                    } else {
                        let column = sql_identifier(expr)
                            .filter(|(_, tail)| tail.trim().is_empty())
                            .map_or_else(|| expr.to_string(), |(name, _)| name);
                        find_sql_col(&result.columns, &column)
                            .or_else(|| find_sql_col(&prepared.columns, &column))
                    }
                    .ok_or_else(|| {
                        "Error: ORDER BY term does not match any column in the result set\n"
                            .to_string()
                    })?;
                    order_keys.push((index, desc, nulls_first));
                }
            }
            scoped.preparing = tables.preparing;
            let row_step = RowStep::prepare(recursive_query, name, &result.columns);
            let mut next = std::mem::take(&mut result.rows);
            let mut queue: VecDeque<Vec<String>> = VecDeque::new();
            let mut seen = BTreeSet::new();
            let fallback_budget = crate::ExecutionBudget::default();
            let budget = tables.budget.unwrap_or(&fallback_budget);
            let mut retained_bytes = 0usize;
            while !scoped.preparing && result.rows.len() < allowance {
                budget.check_cancelled()?;
                for row in next {
                    budget.tick_iteration()?;
                    if !all && seen.contains(&row) {
                        continue;
                    }
                    // Accepted rows stay in the queue or result; UNION also retains a copy.
                    let bytes = row
                        .iter()
                        .fold(size_of::<Vec<String>>(), |bytes, value| {
                            bytes
                                .saturating_add(size_of::<String>())
                                .saturating_add(value.len())
                        })
                        .saturating_mul(if all { 1 } else { 2 });
                    retained_bytes = retained_bytes
                        .checked_add(bytes)
                        .filter(|&bytes| bytes <= budget.limits.max_memory_bytes)
                        .ok_or_else(|| {
                            budget.record_exceeded(crate::ShellLimits::limit_error(
                                "maxMemoryBytes",
                                budget.limits.max_memory_bytes,
                            ))
                        })?;
                    if !all {
                        seen.insert(row.clone());
                    }
                    // Insert after equal keys so ties retain their enqueue order.
                    let index = queue.partition_point(|pending| {
                        for &(column, desc, nulls_first) in &order_keys {
                            let order = compare_sql_order_values(
                                &pending[column],
                                &row[column],
                                desc,
                                nulls_first,
                            );
                            if !order.is_eq() {
                                return order.is_lt();
                            }
                        }
                        true
                    });
                    queue.insert(index, row);
                }
                let Some(row) = queue.pop_front() else {
                    break;
                };
                result.rows.push(row);
                if result.rows.len() >= allowance {
                    break;
                }
                let row = result.rows.last().unwrap();
                next = if let Some(step) = &row_step {
                    step.evaluate(row, &result.metadata, &scoped)?
                } else {
                    scoped.cte_scopes[level].insert(
                        key.clone(),
                        Binding::Rows(Box::new(SqlTable {
                            columns: result.columns.clone(),
                            metadata: result.metadata.clone(),
                            rows: vec![row.clone()],
                            ..SqlTable::default()
                        })),
                    );
                    table(recursive_query, &scoped, views)?.rows
                };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recursive_ctes_check_cancellation_during_evaluation() {
        let budget = crate::ExecutionBudget::default();
        let tables = SqlDatabase {
            budget: Some(&budget),
            ..Default::default()
        };
        budget.cancel_token.cancel();
        let error = match eval_sql_select(
            "WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t) SELECT count(*) FROM t",
            &tables,
            &BTreeMap::new(),
        ) {
            Err(error) => error,
            Ok(_) => panic!("cancelled recursion succeeded"),
        };
        assert_eq!(error, "Execution aborted: cancelled");
    }
}
