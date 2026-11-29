use super::*;

const KEYWORDS: &str = "ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON OR ORDER OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT";

pub(super) fn declaration(sql: &str, kind: &str) -> String {
    let tokens = sql_identifier_tokens(sql);
    let keyword = kind.split_whitespace().last().unwrap();
    let Some(mut position) = tokens
        .iter()
        .position(|(start, end, _)| sql[*start..*end].eq_ignore_ascii_case(keyword))
        .map(|i| i + 1)
    else {
        return sql.to_string();
    };
    if tokens
        .get(position)
        .is_some_and(|(start, end, _)| sql[*start..*end].eq_ignore_ascii_case("IF"))
    {
        position += 3;
    }
    if tokens
        .get(position + 1)
        .is_some_and(|(_, _, word)| word == ".")
    {
        position += 2;
    }
    tokens.get(position).map_or_else(
        || sql.to_string(),
        |(start, _, _)| format!("CREATE {kind} {}", &sql[*start..]),
    )
}

fn identifier(name: &str) -> String {
    if name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !KEYWORDS
            .split_whitespace()
            .any(|keyword| name.eq_ignore_ascii_case(keyword))
    {
        name.to_string()
    } else {
        format!("\"{}\"", name.replace('"', "\"\""))
    }
}

fn glob(text: &str, pattern: &str) -> bool {
    let text: Vec<_> = text.chars().collect();
    let pattern: Vec<_> = pattern.chars().collect();
    let (mut t, mut p) = (0, 0);
    let mut retry = None;
    loop {
        if pattern.get(p) == Some(&'*') {
            p += 1;
            retry = Some((t, p));
            continue;
        }
        if t == text.len() && p == pattern.len() {
            return true;
        }
        let mut next = p + 1;
        let matches = match (text.get(t), pattern.get(p)) {
            (Some(_), Some('?')) => true,
            (Some(value), Some('[')) => {
                let negate = pattern.get(next) == Some(&'^');
                next += usize::from(negate);
                let start = next;
                let mut matched = false;
                while let Some(&c) = pattern.get(next) {
                    if c == ']' && next > start {
                        break;
                    }
                    if pattern.get(next + 1) == Some(&'-')
                        && pattern.get(next + 2).is_some_and(|&end| end != ']')
                    {
                        matched |= c == *value || c <= *value && *value <= pattern[next + 2];
                        next += 3;
                    } else {
                        matched |= c == *value;
                        next += 1;
                    }
                }
                let closed = pattern.get(next) == Some(&']');
                next += 1;
                closed && matched != negate
            }
            (Some(value), Some(c)) => value == c,
            _ => false,
        };
        if matches {
            t += 1;
            p = next;
            continue;
        }
        let Some((retry_t, retry_p)) = &mut retry else {
            return false;
        };
        if *retry_t == text.len() {
            return false;
        }
        *retry_t += 1;
        t = *retry_t;
        p = *retry_p;
    }
}

fn indent_schema(sql: &str) -> String {
    let space = |c: char| matches!(c, ' ' | '\t'..='\r');
    let mut normalized = Vec::new();
    for c in sql.trim_matches(space).chars() {
        let last = normalized.last().copied();
        if space(c) {
            if last == Some('\r') {
                *normalized.last_mut().unwrap() = '\n';
            }
            if last.is_some_and(space) || last == Some('(') {
                continue;
            }
        } else if matches!(c, '(' | ')') && last.is_some_and(space) {
            normalized.pop();
        }
        normalized.push(c);
    }
    while normalized.last().is_some_and(|&c| space(c)) {
        normalized.pop();
    }
    let text: String = normalized.iter().collect();
    if text.len() < 79 {
        return text;
    }
    let index = text.starts_with("CREATE INDEX ") || text.starts_with("CREATE UNIQUE INDEX ");
    let (mut output, mut line) = (String::new(), String::new());
    let (mut quote, mut depth, mut lines, mut is_where) = (None, 0, 0, false);
    let word = |i: usize, keyword: &str| {
        normalized.get(i..i + keyword.len()).is_some_and(|chars| {
            chars
                .iter()
                .zip(keyword.chars())
                .all(|(a, b)| a.eq_ignore_ascii_case(&b))
        }) && !normalized
            .get(i + keyword.len())
            .is_some_and(|c| c.is_ascii_alphanumeric() || *c == '_')
    };
    let mut i = 0;
    while i < normalized.len() {
        let c = normalized[i];
        if quote == Some(c) {
            quote = None;
        } else if matches!(c, '"' | '\'' | '`') {
            quote = Some(c);
        } else if c == '[' {
            quote = Some(']');
        } else if c == '-' && normalized.get(i + 1) == Some(&'-') {
            quote = Some('\n');
        } else if c == '(' {
            depth += 1;
        } else if c == ')' {
            depth -= 1;
            if lines > 0 && depth == 0 && !line.is_empty() && !is_where {
                output.push_str(&line);
                output.push('\n');
                line.clear();
            }
        } else if depth == 0 && index && word(i, "WHERE") {
            is_where = true;
        } else if is_where && depth == 0 && word(i, "AND") {
            output.push_str(&line);
            output.push_str("\n    ");
            line.clear();
        }
        line.push(c);
        let mut rest = i + 1;
        while normalized.get(rest).is_some_and(|&c| space(c) && c != '\n') {
            rest += 1;
        }
        let end_of_line = rest == normalized.len()
            || normalized.get(rest) == Some(&'\n')
            || normalized.get(rest..rest + 2) == Some(&['-', '-']);
        if depth == 1
            && quote.is_none()
            && !is_where
            && (c == '(' || c == '\n' || c == ',' && !end_of_line)
        {
            if c == '\n' {
                line.pop();
            }
            output.push_str(&line);
            output.push_str("\n  ");
            line.clear();
            lines += 1;
            while normalized.get(i + 1).is_some_and(|&c| space(c)) {
                i += 1;
            }
        }
        i += 1;
    }
    output.push_str(&line);
    output
}

pub(super) fn render(
    parts: &[String],
    tables: &SqlDatabase,
    views: &BTreeMap<String, String>,
    triggers: &[SqlTrigger],
) -> Result<String, String> {
    let mut pattern = None;
    let mut no_system = false;
    let mut indent = false;
    let mut debug = false;
    for argument in &parts[1..] {
        match argument.as_str() {
            "--nosys" | "-nosys" => no_system = true,
            "--indent" | "-indent" => indent = true,
            "--debug" | "-debug" => debug = true,
            _ if argument.starts_with('-') => {
                return Err(format!("Unknown option: \"{argument}\"\n"));
            }
            _ if pattern.is_some() => {
                return Err("Usage: .schema ?--indent? ?--nosys? ?LIKE-PATTERN?\n".into());
            }
            _ => pattern = Some(argument.as_str()),
        }
    }
    let mut output = String::new();
    if let Some(pattern) = pattern
        && [
            "sqlite_master",
            "sqlite_schema",
            "sqlite_temp_master",
            "sqlite_temp_schema",
        ]
        .iter()
        .any(|name| sql_like_match(name, pattern, Some('\\')))
    {
        output.push_str(&format!("CREATE TABLE {pattern} (\n  type text,\n  name text,\n  tbl_name text,\n  rootpage integer,\n  sql text\n);\n"));
    }
    if debug {
        output.push_str("SQL: SELECT sql FROM(SELECT shell_add_schema(sql,NULL,name) AS sql, type, tbl_name, name, rowid,1 AS snum, 'main' AS sname FROM main.sqlite_schema");
        if pattern.is_some() {
            output.push_str(" UNION ALL SELECT shell_module_schema(name), 'table', name, name, name, 9e+99, 'main' FROM pragma_module_list");
        }
        output.push_str(") WHERE ");
        if let Some(pattern) = pattern {
            let is_glob = pattern.contains(['*', '?', '[']);
            let target = if pattern.contains('.') {
                "lower(printf('%s.%s',sname,tbl_name))"
            } else {
                "lower(tbl_name)"
            };
            let operator = if is_glob { "GLOB" } else { "LIKE" };
            let escape = if is_glob { "" } else { " ESCAPE '\\' " };
            output.push_str(&format!(
                "{target} {operator} '{}'{} AND ",
                pattern.replace('\'', "''"),
                escape
            ));
        }
        if no_system {
            output.push_str("name NOT LIKE 'sqlite__%%' ESCAPE '_' AND ");
        }
        output.push_str("sql IS NOT NULL ORDER BY snum, rowid;\n");
        return Ok(output);
    }
    let mut entries = Vec::new();
    for (name, table) in &tables.tables {
        if views.contains_key(name) {
            continue;
        }
        entries.push((
            "table",
            name.clone(),
            name.clone(),
            synthesize_table_create_sql(name, table),
        ));
        for (index, sql) in &table.index_sql {
            if sql.is_empty() {
                continue;
            }
            entries.push(("index", index.clone(), name.clone(), sql.clone()));
        }
    }
    if tables
        .schema_order
        .iter()
        .any(|(kind, name)| kind == "table" && name == "sqlite_sequence")
        && !tables.tables.contains_key("sqlite_sequence")
    {
        entries.push((
            "table",
            "sqlite_sequence".into(),
            "sqlite_sequence".into(),
            "CREATE TABLE sqlite_sequence(name,seq)".into(),
        ));
    }
    // Resolve view columns against definitions only; schema inspection must not
    // copy table data or execute expressions and table-valued functions.
    let definitions = SqlDatabase {
        preparing: true,
        tables: tables
            .tables
            .iter()
            .map(|(name, table)| {
                (
                    name.clone(),
                    SqlTable {
                        columns: table.columns.clone(),
                        hidden_star_columns: table.hidden_star_columns.clone(),
                        metadata: table.metadata.clone(),
                        is_fts5: table.is_fts5,
                        ..SqlTable::default()
                    },
                )
            })
            .collect(),
        ..SqlDatabase::default()
    };
    for (name, sql) in views {
        let mut sql = sql.trim_end_matches(';').to_string();
        if let Some((_, explicit, query)) = parse_create_view(&sql)
            && let Ok(view) = eval_sql_select(query, &definitions, views)
            && !view.columns.is_empty()
        {
            let columns = if explicit.is_empty() {
                view.columns
            } else {
                explicit
            };
            let columns = columns
                .iter()
                .map(|column| identifier(column))
                .collect::<Vec<_>>()
                .join(",");
            sql.push_str(&format!("\n/* {}({columns}) */", identifier(name)));
        }
        entries.push(("view", name.clone(), name.clone(), sql));
    }
    for trigger in triggers {
        entries.push((
            "trigger",
            trigger.name.clone(),
            trigger.table.clone(),
            sql_trigger_create_statement(trigger),
        ));
    }
    let order: BTreeMap<_, _> = tables
        .schema_order
        .iter()
        .enumerate()
        .map(|(index, (kind, name))| ((kind.as_str(), name.as_str()), index))
        .collect();
    entries.sort_by_key(|(kind, name, owner, _)| {
        (
            owner.starts_with(SQL_TEMP_PREFIX),
            order
                .get(&(*kind, name.as_str()))
                .copied()
                .unwrap_or(usize::MAX),
        )
    });
    if pattern.is_some() {
        for (name, columns) in [
            ("completion", "candidate"),
            ("fsdir", "name,mode,mtime,data,level"),
            ("generate_series", "value"),
            ("pragma_database_list", "seq,name,file"),
            ("pragma_module_list", "name"),
        ] {
            entries.push((
                "table",
                name.into(),
                name.into(),
                format!("/* {name}({columns}) */"),
            ));
        }
    }
    for (_, name, owner, mut sql) in entries {
        if no_system
            && name
                .get(..7)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case("sqlite_"))
        {
            continue;
        }
        let (schema, table) = owner
            .strip_prefix(SQL_TEMP_PREFIX)
            .map_or(("main", owner.as_str()), |name| ("temp", name));
        if let Some(pattern) = pattern {
            let value = if pattern.contains('.') {
                format!("{schema}.{table}")
            } else {
                table.to_string()
            }
            .to_ascii_lowercase();
            let matches = if pattern.contains(['*', '?', '[']) {
                glob(&value, pattern)
            } else {
                sql_like_match(&value, pattern, Some('\\'))
            };
            if !matches {
                continue;
            }
        }
        if indent && !sql.starts_with("CREATE VIEW ") && !sql.starts_with("CREATE TRIGGER ") {
            sql = indent_schema(&sql);
        }
        if sql.starts_with("CREATE TABLE \"") || sql.starts_with("CREATE TABLE '") {
            sql.insert_str(13, "IF NOT EXISTS ");
        }
        output.push_str(sql.trim_end().trim_end_matches(';'));
        output.push_str(";\n");
    }
    Ok(output)
}
