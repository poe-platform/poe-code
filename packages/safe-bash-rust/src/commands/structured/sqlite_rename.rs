// CHECK, index and generated expressions reference the current row. Rename whole
// identifier tokens, leaving literals, function names and collations intact.
pub(super) fn rename_expression_column(expression: &str, old: &str, new: &str) -> String {
    let mut output = String::with_capacity(expression.len());
    let mut chars = expression.char_indices().peekable();
    let mut previous = "";
    while let Some((start, ch)) = chars.next() {
        let quote = match ch {
            '\'' | '"' | '`' => Some(ch),
            '[' => Some(']'),
            _ => None,
        };
        if let Some(end_quote) = quote {
            let mut closed = false;
            while let Some((_, next)) = chars.next() {
                if next == end_quote {
                    if end_quote != ']' && chars.peek().is_some_and(|(_, c)| *c == end_quote) {
                        chars.next();
                    } else {
                        closed = true;
                        break;
                    }
                }
            }
            if !closed {
                output.push_str(&expression[start..]);
                break;
            }
        } else if ch.is_alphanumeric() || ch == '_' || !ch.is_ascii() {
            while chars.peek().is_some_and(|(_, c)| {
                c.is_alphanumeric() || matches!(c, '_' | '$') || !c.is_ascii()
            }) {
                chars.next();
            }
        } else {
            output.push(ch);
            continue;
        }
        let end = chars.peek().map_or(expression.len(), |(i, _)| *i);
        let token = &expression[start..end];
        let identifier = match quote {
            Some(q) => token[1..token.len() - 1].replace(&format!("{q}{q}"), &q.to_string()),
            None => token.to_string(),
        };
        let following = expression[end..].trim_start();
        if ch != '\''
            && identifier.eq_ignore_ascii_case(old)
            && !following.starts_with(['(', '.'])
            && !(token.eq_ignore_ascii_case("X") && following.starts_with('\''))
            && !previous.eq_ignore_ascii_case("COLLATE")
        {
            if let Some(q) = quote {
                output.push(ch);
                output.push_str(&new.replace(q, &format!("{q}{q}")));
                output.push(q);
            } else if new.starts_with(|ch: char| ch.is_alphabetic() || ch == '_')
                && new
                    .chars()
                    .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '$'))
            {
                output.push_str(new);
            } else {
                output.push('"');
                output.push_str(&new.replace('"', "\"\""));
                output.push('"');
            }
        } else {
            output.push_str(token);
        }
        previous = token;
    }
    output
}

// Resolve each statement/query separately: a trigger's owner does not determine
// the tables referenced by its body, and nested SELECTs can shadow outer columns.
pub(super) fn rename_trigger_column(
    sql: &str,
    table: &str,
    old: &str,
    new: &str,
    tables: &super::SqlDatabase,
) -> String {
    let tokens = super::sql_identifier_tokens(sql);
    let mut scopes = vec![0; tokens.len()];
    let mut parents = vec![None];
    let mut stack = vec![0];
    for (i, (start, end, token)) in tokens.iter().enumerate() {
        if token == ";" || sql[*start..*end].eq_ignore_ascii_case("SELECT") {
            let parent = if token == ";" {
                None
            } else {
                Some(*stack.last().unwrap())
            };
            parents.push(parent);
            *stack.last_mut().unwrap() = parents.len() - 1;
        }
        scopes[i] = *stack.last().unwrap();
        if token == "(" {
            stack.push(scopes[i]);
        } else if token == ")" && stack.len() > 1 {
            stack.pop();
        }
    }
    let mut sources = vec![Vec::<(&str, &str)>::new(); parents.len()];
    let mut declarations = std::collections::BTreeSet::new();
    let mut insert_columns = std::collections::BTreeMap::new();
    for i in 0..tokens.len() {
        let keyword = tokens[i].2.to_ascii_uppercase();
        if !matches!(keyword.as_str(), "UPDATE" | "INTO" | "FROM" | "JOIN")
            || !sql[tokens[i].0..tokens[i].1].eq_ignore_ascii_case(&keyword)
        {
            continue;
        }
        let mut source = i + 1;
        if keyword == "UPDATE"
            && tokens
                .get(source)
                .is_some_and(|t| t.2.eq_ignore_ascii_case("OR"))
        {
            source += 2;
        }
        let Some((_, _, name)) = tokens.get(source) else {
            continue;
        };
        if name == "(" {
            continue;
        }
        declarations.insert(source);
        let mut alias = source + 1;
        if tokens
            .get(alias)
            .is_some_and(|t| t.2.eq_ignore_ascii_case("AS"))
        {
            alias += 1;
        }
        let alias_name = tokens.get(alias).filter(|(start, end, name)| {
            let quoted = sql[*start..*end].starts_with(['"', '`', '[']);
            quoted
                || name
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_alphabetic() || c == '_')
                    && !matches!(
                        name.to_ascii_uppercase().as_str(),
                        "SET"
                            | "VALUES"
                            | "SELECT"
                            | "DEFAULT"
                            | "WHERE"
                            | "JOIN"
                            | "LEFT"
                            | "RIGHT"
                            | "INNER"
                            | "OUTER"
                            | "CROSS"
                            | "FULL"
                            | "ON"
                            | "USING"
                            | "GROUP"
                            | "ORDER"
                            | "HAVING"
                            | "LIMIT"
                            | "UNION"
                            | "EXCEPT"
                            | "INTERSECT"
                            | "RETURNING"
                    )
        });
        if alias_name.is_some() {
            declarations.insert(alias);
        }
        if keyword == "INTO" {
            if tokens.get(source + 1).is_some_and(|t| t.2 == "(") {
                for (column, token) in tokens.iter().enumerate().skip(source + 2) {
                    if token.2 == ")" {
                        break;
                    }
                    insert_columns.insert(column, name.as_str());
                }
            }
        } else {
            sources[scopes[i]].push((name, alias_name.map_or(name.as_str(), |t| t.2.as_str())));
        }
    }
    let mut output = sql.to_string();
    for i in (0..tokens.len()).rev() {
        let (start, end, name) = &tokens[i];
        if !name.eq_ignore_ascii_case(old)
            || declarations.contains(&i)
            || tokens
                .get(i + 1)
                .is_some_and(|t| matches!(t.2.as_str(), "." | "("))
            || i > 0
                && matches!(
                    tokens[i - 1].2.to_ascii_uppercase().as_str(),
                    "AS" | "COLLATE"
                )
        {
            continue;
        }
        let qualifier = (i >= 2 && tokens[i - 1].2 == ".").then(|| tokens[i - 2].2.as_str());
        // OLD/NEW belong to the trigger owner and are rewritten by the caller.
        if qualifier.is_some_and(|q| q.eq_ignore_ascii_case("NEW") || q.eq_ignore_ascii_case("OLD"))
        {
            continue;
        }
        let mut bound = insert_columns.get(&i).copied();
        let mut scope = Some(scopes[i]);
        while bound.is_none() {
            let Some(current) = scope else { break };
            let mut candidates = sources[current].iter().filter(|(name, alias)| {
                qualifier.map_or_else(
                    || {
                        tables
                            .tables
                            .get(super::resolve_sql_table_name(tables, name))
                            .is_some_and(|t| t.columns.iter().any(|c| c.eq_ignore_ascii_case(old)))
                    },
                    |q| q.eq_ignore_ascii_case(alias),
                )
            });
            if let Some((name, _)) = candidates.next() {
                if candidates.next().is_none() {
                    bound = Some(*name);
                }
                break;
            }
            scope = parents[current];
        }
        if bound.is_some_and(|name| {
            super::resolve_sql_table_name(tables, name).eq_ignore_ascii_case(table)
        }) {
            output.replace_range(*start..*end, &format!("\"{}\"", new.replace('"', "\"\"")));
        }
    }
    output
}

// Rewrite declarations in place so INTEGER PRIMARY KEY and other constraints
// survive export. REFERENCES binds its column list to the named parent table.
pub(super) fn rename_table_column(
    sql: &str,
    local: bool,
    table: &str,
    old: &str,
    new: &str,
) -> String {
    let Some(open) = sql.find('(') else {
        return sql.to_string();
    };
    let Some(close) = super::find_matching_paren(&sql[open..]).map(|end| open + end) else {
        return sql.to_string();
    };
    let mut replacements = Vec::new();
    for definition in super::split_top_level_comma(&sql[open + 1..close]) {
        let offset = definition.as_ptr() as usize - sql.as_ptr() as usize;
        let tokens = super::sql_identifier_tokens(definition);
        if local
            && let Some((start, end, name)) = tokens.first()
            && name.eq_ignore_ascii_case(old)
        {
            replacements.push((
                offset + start,
                offset + end,
                format!("\"{}\"", new.replace('"', "\"\"")),
            ));
        }
        let mut index = 0;
        while index < tokens.len() {
            let (start, end, _) = &tokens[index];
            let raw = &definition[*start..*end];
            let references = raw.eq_ignore_ascii_case("REFERENCES");
            let expression = local
                && ["CHECK", "UNIQUE", "KEY", "AS"]
                    .iter()
                    .any(|word| raw.eq_ignore_ascii_case(word));
            let paren = index + if references { 2 } else { 1 };
            if (references || expression)
                && tokens.get(paren).is_some_and(|(_, _, name)| name == "(")
            {
                let begin = tokens[paren].0;
                if let Some(last) =
                    super::find_matching_paren(&definition[begin..]).map(|end| begin + end)
                {
                    if expression || (references && tokens[index + 1].2.eq_ignore_ascii_case(table))
                    {
                        replacements.push((
                            offset + begin,
                            offset + last + 1,
                            rename_expression_column(&definition[begin..=last], old, new),
                        ));
                    }
                    while index < tokens.len() && tokens[index].0 <= last {
                        index += 1;
                    }
                    continue;
                }
            }
            index += 1;
        }
    }
    let mut result = sql.to_string();
    for (start, end, replacement) in replacements.into_iter().rev() {
        result.replace_range(start..end, &replacement);
    }
    result
}

// Change only the declared table name, preserving the rest of the stored schema.
pub(super) fn rename_schema_table(sql: &mut String, keyword: &str, new: &str) {
    let tokens = super::sql_identifier_tokens(sql);
    let Some(position) = tokens
        .iter()
        .position(|(start, end, _)| sql[*start..*end].eq_ignore_ascii_case(keyword))
    else {
        return;
    };
    let mut owner = position + 1;
    if tokens
        .get(owner)
        .is_some_and(|(start, end, _)| sql[*start..*end].eq_ignore_ascii_case("IF"))
    {
        owner += 3; // IF NOT EXISTS
    }
    if tokens
        .get(owner + 1)
        .is_some_and(|(_, _, name)| name == ".")
    {
        owner += 2;
    }
    if let Some((start, end, _)) = tokens.get(owner) {
        let new = new.strip_prefix(super::SQL_TEMP_PREFIX).unwrap_or(new);
        sql.replace_range(*start..*end, &format!("\"{}\"", new.replace('"', "\"\"")));
    }
}

// Preserve declarations (including INTEGER PRIMARY KEY and WITHOUT ROWID) and
// reparse them so persisted SQL and the running connection share the same keys.
pub(super) fn rename_column(tables: &mut super::SqlDatabase, table: &str, old: &str, new: &str) {
    for (name, entry) in &mut tables.tables {
        let local = name.eq_ignore_ascii_case(table);
        if !local
            && !entry
                .foreign_keys
                .iter()
                .any(|key| key.parent_table.eq_ignore_ascii_case(table))
        {
            continue;
        }
        let mut sql = super::synthesize_table_create_sql(name, entry);
        let tokens = super::sql_identifier_tokens(&sql);
        let Some(&(open, _, _)) = tokens
            .iter()
            .find(|(start, end, _)| &sql[*start..*end] == "(")
        else {
            continue;
        };
        let Some(close) = super::find_matching_paren(&sql[open..]) else {
            continue;
        };
        let mut edits = Vec::new();
        for declaration in super::split_top_level_comma(&sql[open + 1..open + close]) {
            let offset = declaration.as_ptr() as usize - sql.as_ptr() as usize;
            let tokens = super::sql_identifier_tokens(declaration);
            let Some((start, end, column)) = tokens.first() else {
                continue;
            };
            let first = &declaration[*start..*end];
            let constraint = ["CONSTRAINT", "PRIMARY", "UNIQUE", "FOREIGN", "CHECK"]
                .iter()
                .any(|keyword| first.eq_ignore_ascii_case(keyword));
            if local && !constraint && column.eq_ignore_ascii_case(old) {
                edits.push((
                    offset + start,
                    offset + end,
                    format!("\"{}\"", new.replace('"', "\"\"")),
                ));
            }
            let mut position = usize::from(!constraint);
            while position < tokens.len() {
                let (start, end, _) = &tokens[position];
                let keyword = &declaration[*start..*end];
                let mut rename = local
                    && ["CHECK", "KEY", "UNIQUE", "AS"]
                        .iter()
                        .any(|candidate| keyword.eq_ignore_ascii_case(candidate));
                if keyword.eq_ignore_ascii_case("REFERENCES") {
                    position += 1;
                    rename = tokens
                        .get(position)
                        .is_some_and(|(_, _, parent)| parent.eq_ignore_ascii_case(table));
                }
                if let Some((start, end, _)) = tokens.get(position + 1)
                    && &declaration[*start..*end] == "("
                    && let Some(close) = super::find_matching_paren(&declaration[*start..])
                {
                    let end = start + close;
                    if rename {
                        edits.push((
                            offset + start + 1,
                            offset + end,
                            rename_expression_column(&declaration[start + 1..end], old, new),
                        ));
                    }
                    while tokens
                        .get(position + 1)
                        .is_some_and(|(start, _, _)| *start <= end)
                    {
                        position += 1;
                    }
                }
                position += 1;
            }
        }
        for (start, end, replacement) in edits.into_iter().rev() {
            sql.replace_range(start..end, &replacement);
        }
        let (mut renamed, _, _) = super::parse_create_table_metadata(&sql);
        renamed.rows = std::mem::take(&mut entry.rows);
        renamed.rowids = std::mem::take(&mut entry.rowids);
        renamed.hidden_star_columns = std::mem::take(&mut entry.hidden_star_columns);
        renamed.next_seq = entry.next_seq;
        renamed.imported_csv = entry.imported_csv;
        renamed.index_sql = std::mem::take(&mut entry.index_sql);
        renamed.unique_indexes.extend(
            std::mem::take(&mut entry.unique_indexes)
                .into_iter()
                .filter(|(name, _, _)| !name.is_empty()),
        );
        *entry = renamed;
    }
}
