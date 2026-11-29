use super::{
    SqlTable, find_matching_paren, find_sql_col, parse_sql_order_term, split_sql_collation,
    split_top_level_comma, sql_identifier_tokens,
};

// Autoindex numbers follow constraint declaration order. Equivalent constraints
// share their first index, including its sort order.
pub(super) fn implicit_index_terms(
    sql: &str,
    table: &SqlTable,
    rowid_alias: Option<usize>,
) -> Vec<(Vec<String>, bool)> {
    let sql = super::strip_sql_comments(sql);
    let Some(open) = sql.find('(') else {
        return Vec::new();
    };
    let Some(close) = find_matching_paren(&sql[open..]) else {
        return Vec::new();
    };
    let mut constraints = Vec::new();
    let mut integer_primary_key = None;
    for declaration in split_top_level_comma(&sql[open + 1..open + close]) {
        let tokens = sql_identifier_tokens(&declaration);
        let mut position = usize::from(
            tokens
                .first()
                .is_some_and(|t| t.2.eq_ignore_ascii_case("CONSTRAINT")),
        ) * 2;
        let table_constraint = tokens.get(position).is_some_and(|t| {
            t.2.eq_ignore_ascii_case("PRIMARY") || t.2.eq_ignore_ascii_case("UNIQUE")
        });
        if !table_constraint {
            position = 1;
        }
        let mut depth = 0;
        while position < tokens.len() {
            let (start, _, keyword) = &tokens[position];
            if keyword == "(" {
                depth += 1;
            } else if keyword == ")" {
                depth -= 1;
            }
            let primary = keyword.eq_ignore_ascii_case("PRIMARY")
                && tokens
                    .get(position + 1)
                    .is_some_and(|t| t.2.eq_ignore_ascii_case("KEY"));
            if depth != 0
                || !declaration[*start..].starts_with(|ch: char| ch.is_ascii_alphabetic())
                || !(primary || keyword.eq_ignore_ascii_case("UNIQUE"))
            {
                position += 1;
                continue;
            }
            let after = position + if primary { 2 } else { 1 };
            let terms = if table_constraint {
                if primary && rowid_alias.is_some() {
                    break;
                }
                let Some((open, _, token)) = tokens.get(after) else {
                    break;
                };
                if token != "(" {
                    break;
                }
                let Some(close) = find_matching_paren(&declaration[*open..]) else {
                    break;
                };
                split_top_level_comma(&declaration[open + 1..open + close])
                    .into_iter()
                    .map(str::to_string)
                    .collect()
            } else {
                let column = &tokens[0];
                if primary && find_sql_col(&table.columns, &column.2) == rowid_alias {
                    position = after;
                    continue;
                }
                let desc = primary
                    && tokens
                        .get(after)
                        .is_some_and(|t| t.2.eq_ignore_ascii_case("DESC"));
                vec![format!(
                    "{}{}",
                    declaration[column.0..column.1].trim(),
                    if desc { " DESC" } else { "" }
                )]
            };
            // SQLite creates a WITHOUT ROWID integer rowid-alias key after
            // assigning numbers to the other declared unique constraints.
            if primary
                && !table_constraint
                && tokens
                    .get(1)
                    .is_some_and(|t| t.2.eq_ignore_ascii_case("INTEGER"))
                && !tokens
                    .get(after)
                    .is_some_and(|t| t.2.eq_ignore_ascii_case("DESC"))
            {
                integer_primary_key = Some((terms, true));
            } else {
                constraints.push((terms, primary));
            }
            if table_constraint {
                break;
            }
            position = after;
        }
    }
    let mut indexes: Vec<(Vec<String>, bool)> = Vec::new();
    let mut keys = Vec::new();
    for (terms, primary) in constraints.into_iter().chain(integer_primary_key) {
        let key: Vec<_> = terms
            .iter()
            .map(|term| {
                let (expr, _, _) = parse_sql_order_term(term);
                let (expr, collation) = split_sql_collation(expr)
                    .map_or((expr, None), |(expr, collation)| (expr, Some(collation)));
                let column = find_sql_col(&table.columns, expr);
                let collation = collation.unwrap_or_else(|| {
                    column
                        .and_then(|i| table.metadata.get(i))
                        .map(|m| m.collation)
                        .unwrap_or_default()
                });
                (column, collation)
            })
            .collect();
        if let Some(index) = keys.iter().position(|existing| existing == &key) {
            indexes[index].1 |= primary;
        } else {
            keys.push(key);
            indexes.push((terms, primary));
        }
    }
    indexes
}
