use crate::commands::{collect_operand, operand_stat};
use crate::ExecutionBudget;
use super::*;
use crate::VfsEntryKind;
use std::cell::Cell;

pub(super) struct Context<'fs> {
    fs: &'fs dyn FuseFileSystem,
    budget: &'fs ExecutionBudget,
    cwd: &'fs str,
    input: Cell<usize>,
}

impl<'fs> Context<'fs> {
    pub(super) fn new(fs: &'fs dyn FuseFileSystem, budget: &'fs ExecutionBudget, cwd: &'fs str) -> Self {
        Self {
            fs,
            budget,
            cwd,
            input: Cell::new(0),
        }
    }

    fn account(&self, bytes: usize) -> Result<(), String> {
        let limit = self.budget.limits.max_input_bytes;
        let size = self
            .input
            .get()
            .checked_add(bytes)
            .filter(|&size| size <= limit)
            .ok_or_else(|| self.budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit)))?;
        self.input.set(size);
        Ok(())
    }

    fn rows(&self, path: &str, base: Option<&str>) -> Result<Vec<Vec<String>>, String> {
        let root = base.map_or_else(|| path.to_string(), |base| format!("{base}/{path}"));
        self.account(root.len().saturating_add(32))?;
        let mut pending = vec![(root, 1usize)];
        let mut rows = Vec::new();
        while let Some((path, level)) = pending.pop() {
            let full = if path.starts_with('/') {
                path.clone()
            } else {
                format!("{}/{path}", self.cwd)
            };
            let stat = if path.is_empty() {
                None
            } else {
                operand_stat(self.fs, self.budget, &full, false).map(|entry| entry.metadata).ok()
            }
            .ok_or_else(|| format!("Error: stepping, cannot stat file: {path}\n"))?;
            let data = match stat.kind {
                VfsEntryKind::File => {
                    let admitted = usize::try_from(stat.size)
                        .map_err(|_| self.budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", self.budget.limits.max_input_bytes)))?;
                    self.account(admitted)?;
                    let bytes = collect_operand(self.fs, self.budget, &full)?;
                    if bytes.len() > admitted {
                        self.account(bytes.len() - admitted)?;
                    }
                    sql_blob_value(&bytes)
                }
                VfsEntryKind::Symlink => {
                    let mut resolution = self.budget.fuse_path_options(&full)?;
                    resolution.follow_final = false;
                    let mut link = crate::vfs::fuse_runtime::resolve_fuse_path(
                        self.fs, &crate::vfs::stream_string_to_bytes(&full), &resolution,
                    )?;
                    let target = self.fs.readlink(link.entry.ino, &resolution.operation);
                    link.forget()?;
                    let target = crate::vfs::bytes_to_stream_string(&target?);
                    self.account(target.len())?;
                    sql_text_value(&target)
                }
                _ => SQL_NULL.to_string(),
            };
            let name = base.map_or(path.as_str(), |base| &path[base.len() + 1..]);
            rows.push(vec![
                sql_text_value(name),
                stat.mode.to_string(),
                ((stat.mtime_ms / 1000.0).floor() as i64).to_string(),
                data,
                level.to_string(),
            ]);
            if stat.kind == VfsEntryKind::Directory {
                let remaining = self.budget.limits.max_input_bytes.saturating_sub(self.input.get()) / 32;
                let options = crate::vfs::fuse_runtime::FuseReadDirectoryOptions {
                    resolution: self.budget.fuse_path_options(&full)?,
                    max_entries: Some(remaining),
                    max_bytes: Some(self.budget.limits.max_input_bytes.saturating_sub(self.input.get())),
                };
                let children = crate::vfs::fuse_runtime::read_fuse_directory(
                    self.fs, &crate::vfs::stream_string_to_bytes(&full), &options,
                )?;
                for child in children.into_iter().rev() {
                    let name = crate::vfs::bytes_to_stream_string(&child.name);
                    if name != "." && name != ".." {
                        // Bound the traversal frontier before retaining its paths.
                        self.account(path.len().saturating_add(name.len()).saturating_add(33))?;
                        pending.push((format!("{path}/{name}"), level + 1));
                    }
                }
            }
        }
        Ok(rows)
    }
}

pub(super) fn is_source(source: &str) -> bool {
    sql_identifier(source.trim()).is_some_and(|(name, rest)| {
        name.eq_ignore_ascii_case("fsdir") && rest.trim_start().starts_with('(')
    })
}

pub(super) fn table(
    source: &str,
    left: Option<SqlTable>,
    tables: &SqlDatabase,
) -> Result<SqlTable, String> {
    if tables.indirect_sql.get() {
        return Err("Error: in prepare, unsafe use of virtual table \"fsdir\"\n".into());
    }
    let open = source.find('(').ok_or("Error: incomplete input\n")?;
    let close = open + find_matching_paren(&source[open..]).ok_or("Error: incomplete input\n")?;
    let args = if source[open + 1..close].trim().is_empty() {
        Vec::new()
    } else {
        split_top_level_comma(&source[open + 1..close])
    };
    if args.len() > 2 {
        return Err("Error: in prepare, too many arguments on fsdir() - max 2\n".into());
    }
    let aliases = sql_identifier_tokens(source[close + 1..].trim());
    let alias = aliases
        .first()
        .and_then(|token| {
            if token.2.eq_ignore_ascii_case("AS") {
                aliases.get(1)
            } else {
                Some(token)
            }
        })
        .map_or("fsdir", |token| token.2.as_str());
    let left = left.unwrap_or_else(|| SqlTable {
        rows: vec![Vec::new()],
        ..SqlTable::default()
    });
    let mut rows = Vec::new();
    if !tables.preparing {
        for row in &left.rows {
            if args.is_empty() {
                return Err("Error: stepping, table function fsdir requires an argument\n".into());
            }
            let values = args
                .iter()
                .map(|arg| {
                    let value = eval_sql_row_expr(arg, &left.columns, &left.metadata, row, tables)?;
                    if value == SQL_NULL {
                        return Ok(None);
                    }
                    let text = sql_blob_bytes(&value).map_or_else(
                        || sql_value_text(&value).to_string(),
                        |bytes| String::from_utf8_lossy(&bytes).into_owned(),
                    );
                    Ok(Some(text.split('\0').next().unwrap().to_string()))
                })
                .collect::<Result<Vec<_>, String>>()?;
            let path = values[0]
                .as_deref()
                .ok_or("Error: stepping, table function fsdir requires a non-NULL argument\n")?;
            let base = values.get(1).and_then(|value| value.as_deref());
            let context = tables
                .fsdir
                .as_ref()
                .ok_or("Error: fsdir requires a command filesystem\n")?;
            for values in context.rows(path, base)? {
                let mut combined = row.clone();
                combined.extend(values);
                rows.push(combined);
            }
        }
    }
    let mut column_labels = left.column_labels().to_vec();
    let mut columns = left.columns;
    for name in ["name", "mode", "mtime", "data", "level"] {
        columns.push(format!("{alias}.{name}"));
        column_labels.push(name.to_string());
    }
    Ok(SqlTable {
        columns,
        column_labels,
        rows,
        metadata: left.metadata,
        hidden_star_columns: left.hidden_star_columns,
        ..SqlTable::default()
    })
}
