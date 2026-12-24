use super::*;

pub(super) fn definition(sql: &str) -> Option<SqlTable> {
    let tokens = sql_identifier_tokens(sql);
    let using = tokens
        .iter()
        .position(|(_, _, word)| word.eq_ignore_ascii_case("USING"))?;
    if !tokens.get(using + 1)?.2.eq_ignore_ascii_case("rtree") {
        return None;
    }
    let open = tokens.get(using + 2)?;
    if open.2 != "(" {
        return None;
    }
    let close = sql.rfind(')')?;
    let columns: Vec<String> = split_top_level_comma(&sql[open.1..close])
        .iter()
        .filter_map(|column| sql_identifier(column.trim()).map(|(name, _)| name))
        .collect();
    if columns.len() < 3 || columns.len() > 11 || columns.len() % 2 != 1 {
        return None;
    }
    let id = columns[0].clone();
    Some(SqlTable {
        metadata: columns
            .iter()
            .enumerate()
            .map(|(i, _)| SqlColumnMetadata {
                declared_type: if i == 0 { "INTEGER" } else { "REAL" }.into(),
                affinity: SqlAffinity::Numeric,
                ..Default::default()
            })
            .collect(),
        columns,
        primary_key_cols: vec![id.clone()],
        unique_indexes: vec![(String::new(), vec![id], false)],
        is_rtree: true,
        create_sql: sqlite_schema::declaration(sql, "VIRTUAL TABLE"),
        ..Default::default()
    })
}

pub(super) fn normalize(
    table: &SqlTable,
    row: &mut [String],
    name: &str,
    budget: Option<&ExecutionBudget>,
) -> Result<(), String> {
    if !table.is_rtree {
        return Ok(());
    }
    if let Some(budget) = budget {
        budget.tick_iteration()?;
        // Account for the retained row and statement rollback copies. This
        // command's guard also covers later RTree updates and replacements.
        budget
            .alloc_guard
            .try_reserve(row.len().saturating_mul(96))?;
    }
    // Retain INTEGER storage and SQLite's saturating text/BLOB prefix conversions.
    row[0] = sqlite_printf::integer(&row[0]).to_string();
    for c in (1..row.len()).step_by(2) {
        let min = sqlite_printf::real(&row[c]);
        let max = sqlite_printf::real(&row[c + 1]);
        if min > max {
            return Err(format!(
                "Error: rtree constraint failed: {name}.({}<={})\n",
                table.columns[c],
                table.columns[c + 1]
            ));
        }
        for (index, value, lower) in [(c, min, true), (c + 1, max, false)] {
            let mut rounded = value as f32;
            if if lower {
                f64::from(rounded) > value
            } else {
                f64::from(rounded) < value
            } {
                let away = if lower { value < 0.0 } else { value > 0.0 };
                rounded = (value
                    * if away {
                        1.0 + 1.0 / 8388608.0
                    } else {
                        1.0 - 1.0 / 8388608.0
                    }) as f32;
            }
            row[index] = format!("{:?}", f64::from(rounded));
        }
    }
    Ok(())
}

pub(super) struct Shadow {
    pub suffix: &'static str,
    pub columns: &'static str,
    pub rows: Vec<(i64, Vec<SqlBtreeVal>)>,
}

struct Cell {
    id: i64,
    coordinates: Vec<f32>,
}

pub(super) fn shadows(
    table: &SqlTable,
    budget: Option<&ExecutionBudget>,
) -> Result<[Shadow; 3], String> {
    if let Some(budget) = budget {
        budget.alloc_guard.try_reserve(
            table
                .rows
                .len()
                .saturating_add(51)
                .saturating_mul(table.columns.len())
                .saturating_mul(64),
        )?;
    }
    let mut node = Shadow {
        suffix: "node",
        columns: "nodeno INTEGER PRIMARY KEY,data",
        rows: Vec::new(),
    };
    let mut rowid = Shadow {
        suffix: "rowid",
        columns: "rowid INTEGER PRIMARY KEY,nodeno",
        rows: Vec::new(),
    };
    let mut parent = Shadow {
        suffix: "parent",
        columns: "nodeno INTEGER PRIMARY KEY,parentnode",
        rows: Vec::new(),
    };
    let cell_size = 8 + (table.columns.len() - 1) * 4;
    let mut cells = Vec::new();
    for row in &table.rows {
        if let Some(budget) = budget {
            budget.tick_iteration()?;
        }
        cells.push(Cell {
            id: row[0].parse().unwrap_or(0),
            coordinates: row[1..].iter().map(|v| v.parse().unwrap_or(0.0)).collect(),
        });
    }
    let mut depth = 0u16;
    let mut next_id = 2;
    loop {
        let root = cells.len() <= 51;
        let groups = cells.len().div_ceil(51).max(1);
        let group_size = cells.len().div_ceil(groups).max(1);
        let mut upper = Vec::new();
        for group in 0..groups {
            if let Some(budget) = budget {
                budget.tick_iteration()?;
            }
            let children = &cells[group * group_size..((group + 1) * group_size).min(cells.len())];
            let id = if root {
                1
            } else {
                let id = next_id;
                next_id += 1;
                id
            };
            let mut bytes = vec![0u8; 4 + 51 * cell_size];
            bytes[..2].copy_from_slice(&(if root { depth } else { 0 }).to_be_bytes());
            bytes[2..4].copy_from_slice(&(children.len() as u16).to_be_bytes());
            let mut bounds: Vec<f32> = (1..table.columns.len())
                .map(|c| {
                    if c % 2 == 1 {
                        f32::INFINITY
                    } else {
                        f32::NEG_INFINITY
                    }
                })
                .collect();
            for (i, child) in children.iter().enumerate() {
                if let Some(budget) = budget {
                    budget.tick_iteration()?;
                }
                let offset = 4 + i * cell_size;
                bytes[offset..offset + 8].copy_from_slice(&child.id.to_be_bytes());
                for (c, &value) in child.coordinates.iter().enumerate() {
                    bytes[offset + 8 + c * 4..offset + 12 + c * 4]
                        .copy_from_slice(&value.to_be_bytes());
                    bounds[c] = if c % 2 == 0 {
                        bounds[c].min(value)
                    } else {
                        bounds[c].max(value)
                    };
                }
                (if depth == 0 { &mut rowid } else { &mut parent })
                    .rows
                    .push((child.id, vec![SqlBtreeVal::Null, SqlBtreeVal::Int(id)]));
            }
            node.rows
                .push((id, vec![SqlBtreeVal::Null, SqlBtreeVal::Blob(bytes)]));
            upper.push(Cell {
                id,
                coordinates: bounds,
            });
        }
        if root {
            return Ok([node, rowid, parent]);
        }
        cells = upper;
        depth += 1;
    }
}

pub(super) fn restore(tables: &mut SqlDatabase) -> Result<(), &'static str> {
    let names: Vec<_> = tables
        .tables
        .iter()
        .filter(|(_, table)| table.is_rtree)
        .map(|(name, _)| name.clone())
        .collect();
    for name in names {
        let shadow = tables
            .tables
            .get(&format!("{name}_node"))
            .ok_or("malformed RTree node")?;
        let mut nodes = BTreeMap::new();
        for row in &shadow.rows {
            let id = row
                .first()
                .and_then(|v| v.parse::<i64>().ok())
                .ok_or("malformed RTree node")?;
            let bytes = row
                .get(1)
                .and_then(|v| sql_blob_bytes(v))
                .ok_or("malformed RTree node")?;
            nodes.insert(id, bytes);
        }
        let root = nodes
            .get(&1)
            .filter(|b| b.len() >= 4)
            .ok_or("malformed RTree node")?;
        let depth = u16::from_be_bytes([root[0], root[1]]);
        if depth > 40 {
            return Err("malformed RTree depth");
        }
        let mut pending = vec![(1, depth)];
        let mut visited = BTreeSet::new();
        let table = tables.tables.get_mut(&name).unwrap();
        let cell_size = 8 + (table.columns.len() - 1) * 4;
        while let Some((id, depth)) = pending.pop() {
            if let Some(budget) = tables.budget {
                budget
                    .tick_iteration()
                    .map_err(|_| "RTree resource limit exceeded")?;
            }
            let bytes = nodes
                .get(&id)
                .filter(|b| b.len() >= 4)
                .ok_or("malformed RTree node")?;
            if !visited.insert(id) {
                return Err("malformed RTree node");
            }
            let count = usize::from(u16::from_be_bytes([bytes[2], bytes[3]]));
            if 4 + count * cell_size > bytes.len() {
                return Err("malformed RTree node");
            }
            for i in 0..count {
                if let Some(budget) = tables.budget {
                    budget
                        .tick_iteration()
                        .map_err(|_| "RTree resource limit exceeded")?;
                }
                let offset = 4 + i * cell_size;
                let id = i64::from_be_bytes(bytes[offset..offset + 8].try_into().unwrap());
                if depth > 0 {
                    pending.push((id, depth - 1));
                    if pending.len() > nodes.len() {
                        return Err("malformed RTree node");
                    }
                } else {
                    if let Some(budget) = tables.budget {
                        budget
                            .alloc_guard
                            .try_reserve(table.columns.len().saturating_mul(96))
                            .map_err(|_| "RTree memory budget exceeded")?;
                    }
                    let mut row = vec![id.to_string()];
                    for c in 0..table.columns.len() - 1 {
                        let value = f32::from_be_bytes(
                            bytes[offset + 8 + c * 4..offset + 12 + c * 4]
                                .try_into()
                                .unwrap(),
                        );
                        row.push(format!("{:?}", f64::from(value)));
                    }
                    table.rowids.push(id);
                    table.rows.push(row);
                }
            }
        }
        for suffix in ["node", "rowid", "parent"] {
            tables.tables.remove(&format!("{name}_{suffix}"));
        }
    }
    Ok(())
}
