use super::*;

pub(super) fn table(
    source: &str,
    left: Option<SqlTable>,
    tables: &SqlDatabase,
) -> Result<SqlTable, String> {
    let open = source.find('(').ok_or("Error: incomplete input\n")?;
    let close = open + find_matching_paren(&source[open..]).ok_or("Error: incomplete input\n")?;
    let args = if source[open + 1..close].trim().is_empty() {
        Vec::new()
    } else {
        split_top_level_comma(&source[open + 1..close])
    };
    if args.len() > 2 {
        return Err("Error: too many arguments on fsdir() - max 2\n".into());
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
    let labels: Vec<String> = ["name", "mode", "mtime", "data", "level"]
        .map(String::from)
        .to_vec();
    let left = left.unwrap_or_else(|| SqlTable {
        rows: vec![Vec::new()],
        ..SqlTable::default()
    });
    let mut columns = left.columns.clone();
    columns.extend(labels.iter().map(|label| format!("{alias}.{label}")));
    let mut column_labels = left.column_labels().to_vec();
    column_labels.extend(labels);
    let mut table = SqlTable {
        columns,
        column_labels,
        ..SqlTable::default()
    };
    if tables.in_trigger || !tables.preparing_views.borrow().is_empty() {
        return Err("Error: unsafe use of virtual table \"fsdir\"\n".into());
    }
    if tables.preparing {
        return Ok(table);
    }
    let Some(arg) = args.first() else {
        return Err("Error: table function fsdir requires an argument\n".into());
    };
    for row in &left.rows {
        let name = eval_sql_row_expr(arg, &left.columns, &left.metadata, row, tables)?;
        if name == SQL_NULL {
            return Err("Error: table function fsdir requires a non-NULL argument\n".into());
        }
        let base = args
            .get(1)
            .map(|arg| eval_sql_row_expr(arg, &left.columns, &left.metadata, row, tables))
            .transpose()?;
        let base = base
            .as_deref()
            .filter(|value| *value != SQL_NULL)
            .map(path_text);
        let (fs, cwd) = tables
            .filesystem
            .ok_or("Error: fsdir requires a command filesystem\n")?;
        let limits = fs.shell_limits();
        let mut input_bytes = tables.fsdir_input_bytes.get();
        let mut pending = vec![(path_text(&name), 1usize)];
        while let Some((name, level)) = pending.pop() {
            if table.rows.len().saturating_add(pending.len()) >= limits.max_loop_iterations {
                return Err(fs.limit_error("maxLoopIterations", limits.max_loop_iterations));
            }
            let operand = match base.as_deref() {
                Some(base) => format!("{base}/{name}"),
                None => name.clone(),
            };
            if operand.is_empty() {
                return Err("Error: cannot stat file: \n".into());
            }
            let path = crate::vfs::path::absolute_operand(cwd, &operand);
            let stat = (if operand.ends_with('/') {
                fs.stat(&path)
            } else {
                fs.lstat(&path)
            })
            .map_err(|error| {
                if error.starts_with("Execution aborted:") {
                    error
                } else {
                    format!("Error: cannot stat file: {operand}\n")
                }
            })?;
            if operand.ends_with('/') && stat.kind != crate::vfs::VfsEntryKind::Directory {
                return Err(format!("Error: cannot stat file: {operand}\n"));
            }
            input_bytes = input_bytes.saturating_add(name.len()).saturating_add(
                if stat.kind == crate::vfs::VfsEntryKind::Directory {
                    0
                } else {
                    stat.size
                },
            );
            if input_bytes > limits.max_input_bytes {
                return Err(fs.limit_error("maxInputBytes", limits.max_input_bytes));
            }
            let data = match stat.kind {
                crate::vfs::VfsEntryKind::File => sql_blob_value(&fs.read_file(&path)?),
                crate::vfs::VfsEntryKind::Symlink => sql_text_value(&fs.readlink(&path)?),
                _ => SQL_NULL.to_string(),
            };
            tables.fsdir_input_bytes.set(input_bytes);
            let mut result = row.clone();
            result.extend([
                sql_text_value(&name),
                stat.mode.to_string(),
                ((stat.mtime_ms / 1000.0).floor() as i64).to_string(),
                data,
                level.to_string(),
            ]);
            table.rows.push(result);
            if stat.kind == crate::vfs::VfsEntryKind::Directory {
                let children = fs.read_dir(&path)?;
                if table
                    .rows
                    .len()
                    .saturating_add(pending.len())
                    .saturating_add(children.len())
                    > limits.max_loop_iterations
                {
                    return Err(fs.limit_error("maxLoopIterations", limits.max_loop_iterations));
                }
                for child in children.into_iter().rev() {
                    pending.push((format!("{name}/{child}"), level + 1));
                }
            }
        }
    }
    Ok(table)
}

fn path_text(value: &str) -> String {
    let text = sql_blob_bytes(value).map_or_else(
        || sql_value_text(value).to_string(),
        |bytes| String::from_utf8_lossy(&bytes).into_owned(),
    );
    text.split('\0').next().unwrap_or("").to_string()
}
