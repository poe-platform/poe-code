//! Table bindings in schema SQL: aliases and CTEs shadow outer table names.
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn foreign_keys(tables: &mut super::SqlDatabase, old: &str, new: &str) {
    let quoted = format!("\"{}\"", new.replace('"', "\"\""));
    for (name, table) in &mut tables.tables {
        if !table
            .foreign_keys
            .iter()
            .any(|key| key.parent_table.eq_ignore_ascii_case(old))
        {
            continue;
        }
        let mut sql = super::synthesize_table_create_sql(name, table);
        let tokens = super::sql_identifier_tokens(&sql);
        let mut depth = 0;
        let mut targets = Vec::new();
        for (i, (start, end, _)) in tokens.iter().enumerate() {
            match &sql[*start..*end] {
                "(" => depth += 1,
                ")" => depth -= 1,
                word if depth == 1 && word.eq_ignore_ascii_case("REFERENCES") => {
                    if let Some((start, end, _)) = tokens.get(i + 1)
                        && super::sql_identifier(&sql[*start..*end])
                            .is_some_and(|(name, _)| name.eq_ignore_ascii_case(old))
                    {
                        targets.push((*start, *end));
                    }
                }
                _ => {}
            }
        }
        for (start, end) in targets.into_iter().rev() {
            sql.replace_range(start..end, &quoted);
        }
        table.create_sql = sql;
        for key in &mut table.foreign_keys {
            if key.parent_table.eq_ignore_ascii_case(old) {
                new.clone_into(&mut key.parent_table);
            }
        }
    }
}

struct Scope {
    parent: Option<usize>,
    bindings: BTreeMap<String, bool>,
}

struct Query<'a> {
    start: usize,
    scope: usize,
    ctes: &'a BTreeSet<String>,
    declarations: BTreeSet<usize>,
    groups: BTreeSet<usize>,
    group_queries: BTreeSet<usize>,
}

struct Rename<'a> {
    sql: &'a str,
    old: String,
    tokens: Vec<(usize, usize, String)>,
    closes: BTreeMap<usize, usize>,
    scopes: Vec<Scope>,
    renamed: BTreeSet<usize>,
}

impl Rename<'_> {
    fn word(&self, index: usize, word: &str) -> bool {
        self.tokens
            .get(index)
            .is_some_and(|(start, end, _)| self.sql[*start..*end].eq_ignore_ascii_case(word))
    }

    fn symbol(&self, index: usize, symbol: &str) -> bool {
        self.tokens
            .get(index)
            .is_some_and(|(start, end, _)| &self.sql[*start..*end] == symbol)
    }

    fn identifier(&self, index: usize) -> Option<String> {
        let (start, end, _) = self.tokens.get(index)?;
        let raw = &self.sql[*start..*end];
        if !raw.starts_with(|ch: char| {
            ch.is_alphabetic() || matches!(ch, '_' | '"' | '\'' | '`' | '[')
        }) {
            return None;
        }
        super::sql_identifier(raw).map(|(name, _)| name.to_lowercase())
    }

    fn visit(
        &mut self,
        start: usize,
        end: usize,
        parent: Option<usize>,
        inherited: &BTreeSet<String>,
        table_group: bool,
    ) {
        let mut statement = start;
        let mut i = start;
        while i < end {
            if let Some(close) = self.closes.get(&i) {
                i = close + 1;
                continue;
            }
            if self.symbol(i, ";") {
                self.visit(statement, i, parent, inherited, false);
                statement = i + 1;
            }
            i += 1;
        }
        if statement != start {
            self.visit(statement, end, parent, inherited, false);
            return;
        }
        let mut query = start;
        let mut ctes = inherited.clone();
        let mut definitions = Vec::new();
        if self.word(query, "WITH") {
            query += 1;
            if self.word(query, "RECURSIVE") {
                query += 1;
            }
            while query < end {
                ctes.insert(self.tokens[query].2.to_lowercase());
                query += 1;
                if let Some(close) = self.closes.get(&query) {
                    query = close + 1;
                }
                if !self.word(query, "AS") {
                    return;
                }
                query += 1;
                if self.word(query, "NOT") {
                    query += 1;
                }
                if self.word(query, "MATERIALIZED") {
                    query += 1;
                }
                let Some(close) = self.closes.get(&query).copied() else {
                    return;
                };
                definitions.push((query + 1, close));
                query = close + 1;
                if !self.symbol(query, ",") {
                    break;
                }
                query += 1;
            }
        }
        for (begin, finish) in definitions {
            self.visit(begin, finish, parent, &ctes, false);
        }
        let mut branch = query;
        let mut i = query;
        while i < end {
            if let Some(close) = self.closes.get(&i) {
                i = close + 1;
                continue;
            }
            if self.word(i, "UNION") || self.word(i, "EXCEPT") || self.word(i, "INTERSECT") {
                self.visit(branch, i, parent, &ctes, false);
                branch = if self.word(i + 1, "ALL") || self.word(i + 1, "DISTINCT") {
                    i + 2
                } else {
                    i + 1
                };
                i = branch;
            } else {
                i += 1;
            }
        }
        if branch != query {
            self.visit(branch, end, parent, &ctes, false);
            return;
        }
        let scope = self.scopes.len();
        self.scopes.push(Scope {
            parent,
            bindings: BTreeMap::new(),
        });
        let mut context = Query {
            start: query,
            scope,
            ctes: &ctes,
            declarations: BTreeSet::new(),
            groups: BTreeSet::new(),
            group_queries: BTreeSet::new(),
        };
        self.sources(query, end, table_group, &mut context);
        self.contents(query, end, &context);
    }

    fn source(&mut self, index: usize, write: bool, query: &mut Query<'_>) -> usize {
        let mut target = index;
        let mut schema = None;
        let mut group = None;
        let mut matches = false;
        let mut name = None;
        let mut after;
        if let Some(close) = self.closes.get(&index).copied() {
            if !self.word(index + 1, "SELECT")
                && !self.word(index + 1, "WITH")
                && !self.word(index + 1, "VALUES")
            {
                group = Some(close);
            }
            after = close + 1;
        } else {
            if self.identifier(index).is_none() {
                return index;
            }
            query.declarations.insert(index);
            if self.symbol(index + 1, ".") {
                target = index + 2;
                query.declarations.insert(target);
                schema = self.identifier(index);
            }
            name = self.identifier(target);
            after = target + 1;
            if !write && let Some(close) = self.closes.get(&after) {
                after = close + 1;
            } else {
                matches = name.as_ref().is_some_and(|name| {
                    name == &self.old && (write || schema.is_some() || !query.ctes.contains(name))
                });
                if matches {
                    self.renamed.insert(target);
                }
            }
        }
        let explicit_alias = self.word(after, "AS");
        if explicit_alias {
            after += 1;
        }
        let has_alias = self.tokens.get(after).is_some_and(|(start, end, _)| {
            let raw = &self.sql[*start..*end];
            if raw.starts_with(['"', '`', '[']) || explicit_alias && raw.starts_with('\'') {
                return true;
            }
            self.identifier(after).is_some()
                && !raw.starts_with('\'')
                && !matches!(
                    raw.to_ascii_uppercase().as_str(),
                    "WHERE"
                        | "SET"
                        | "DEFAULT"
                        | "VALUES"
                        | "SELECT"
                        | "RETURNING"
                        | "JOIN"
                        | "LEFT"
                        | "RIGHT"
                        | "INNER"
                        | "OUTER"
                        | "CROSS"
                        | "FULL"
                        | "NATURAL"
                        | "ON"
                        | "USING"
                        | "GROUP"
                        | "ORDER"
                        | "HAVING"
                        | "LIMIT"
                        | "OFFSET"
                        | "UNION"
                        | "EXCEPT"
                        | "INTERSECT"
                        | "INDEXED"
                        | "NOT"
                        | "WINDOW"
                )
        });
        if has_alias {
            if group.is_some() {
                query.group_queries.insert(index);
            }
            query.declarations.insert(after);
            if let Some(alias) = self.identifier(after) {
                self.scopes[query.scope].bindings.insert(alias, false);
            }
            return after;
        }
        if let Some(close) = group {
            query.groups.insert(index);
            self.sources(index + 1, close, true, query);
        }
        if let Some(name) = name {
            if matches {
                self.scopes[query.scope].bindings.insert(
                    format!("{}.{name}", schema.as_deref().unwrap_or("main")),
                    true,
                );
            }
            self.scopes[query.scope].bindings.insert(name, matches);
        }
        after.saturating_sub(1)
    }

    fn sources(&mut self, begin: usize, end: usize, mut in_from: bool, query: &mut Query<'_>) {
        let mut i = begin;
        while i < end {
            if !(in_from && i == begin) && let Some(close) = self.closes.get(&i) {
                i = close + 1;
                continue;
            }
            if [
                "WHERE",
                "SET",
                "VALUES",
                "RETURNING",
                "GROUP",
                "ORDER",
                "HAVING",
                "LIMIT",
                "WINDOW",
            ]
            .iter()
            .any(|word| self.word(i, word))
            {
                in_from = false;
            }
            let from = self.word(i, "FROM")
                && !(i >= 2
                    && self.word(i - 1, "DISTINCT")
                    && (self.word(i - 2, "IS") || self.word(i - 2, "NOT")));
            let update = i == query.start && self.word(i, "UPDATE");
            let into = self.word(i, "INTO")
                && (self.word(query.start, "INSERT") || self.word(query.start, "REPLACE"));
            if update
                || into
                || from
                || self.word(i, "JOIN")
                || in_from && (self.symbol(i, ",") || i == begin)
            {
                let mut next = if in_from && i == begin { i } else { i + 1 };
                if update && self.word(next, "OR") {
                    next += 2;
                }
                let write = update || into || from && self.word(query.start, "DELETE");
                in_from = !write;
                i = self.source(next, write, query);
            }
            i += 1;
        }
    }

    fn contents(&mut self, begin: usize, end: usize, query: &Query<'_>) {
        let mut i = begin;
        while i < end {
            if let Some(close) = self.closes.get(&i).copied() {
                if query.groups.contains(&i) {
                    self.contents(i + 1, close, query);
                } else {
                    self.visit(
                        i + 1,
                        close,
                        Some(query.scope),
                        query.ctes,
                        query.group_queries.contains(&i),
                    );
                }
                i = close + 1;
                continue;
            }
            if !query.declarations.contains(&i)
                && self.tokens[i].2.to_lowercase() == self.old
                && self.symbol(i + 1, ".")
            {
                let qualifier = if i >= 2 && self.symbol(i - 1, ".") {
                    format!("{}.{}", self.tokens[i - 2].2.to_lowercase(), self.old)
                } else {
                    self.old.clone()
                };
                let mut scope = Some(query.scope);
                while let Some(index) = scope {
                    if let Some(matches) = self.scopes[index].bindings.get(&qualifier) {
                        if *matches {
                            self.renamed.insert(i);
                        }
                        break;
                    }
                    scope = self.scopes[index].parent;
                }
            }
            i += 1;
        }
    }
}

pub(super) fn references(sql: &str, old: &str, new: &str) -> String {
    let tokens = super::sql_identifier_tokens(sql);
    let mut closes = BTreeMap::new();
    let mut stack = Vec::new();
    for (i, (start, end, _)) in tokens.iter().enumerate() {
        match &sql[*start..*end] {
            "(" => stack.push(i),
            ")" => {
                if let Some(open) = stack.pop() {
                    closes.insert(open, i);
                }
            }
            _ => {}
        }
    }
    let mut rename = Rename {
        sql,
        old: old.to_lowercase(),
        tokens,
        closes,
        scopes: Vec::new(),
        renamed: BTreeSet::new(),
    };
    let len = rename.tokens.len();
    if rename.word(0, "CREATE") {
        if let Some(trigger) = (0..len).find(|i| rename.word(*i, "TRIGGER")) {
            if let Some(begin) = (trigger + 1..len).find(|i| rename.word(*i, "BEGIN")) {
                if let Some(when) = (trigger + 1..begin).find(|i| rename.word(*i, "WHEN")) {
                    rename.visit(when + 1, begin, None, &BTreeSet::new(), false);
                }
                rename.visit(
                    begin + 1,
                    len.saturating_sub(1),
                    None,
                    &BTreeSet::new(),
                    false,
                );
            }
        } else if let Some(as_pos) = (0..len).find(|i| rename.word(*i, "AS")) {
            rename.visit(as_pos + 1, len, None, &BTreeSet::new(), false);
        }
    } else {
        rename.visit(0, len, None, &BTreeSet::new(), false);
    }
    let quoted = format!("\"{}\"", new.replace('"', "\"\""));
    let mut output = sql.to_owned();
    for i in rename.renamed.iter().rev() {
        output.replace_range(rename.tokens[*i].0..rename.tokens[*i].1, &quoted);
    }
    output
}
