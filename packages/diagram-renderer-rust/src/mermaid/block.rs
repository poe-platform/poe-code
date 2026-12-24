use super::{EDGE_OPS, Graph, Group, Node, Pill, Statement, identifier_len, parse_node, scanner};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Container {
    columns: usize,
    cells: Vec<Cell>,
}
struct Cell {
    item: Item,
    span: usize,
}
enum Item {
    Node(usize),
    Group(usize),
    Space,
}
pub(super) struct Grid(Vec<Container>);
const LIMIT: &str = "mmdc: E_LIMIT: Block layout work budget exceeded\n";

fn span<'a>(rest: &'a str, stmt: &Statement, limit: usize) -> Result<(usize, &'a str), String> {
    let Some(tail) = rest.strip_prefix(':') else {
        return Ok((1, rest));
    };
    let len = tail.bytes().take_while(u8::is_ascii_digit).count();
    let value = tail[..len]
        .parse::<usize>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| stmt.error("E_SYNTAX", rest, "Block span must be a positive integer"))?;
    if value > limit / 300 {
        return Err(LIMIT.into());
    }
    Ok((value, tail[len..].trim_start()))
}

pub(super) fn parse<'a>(
    stmts: &'a [Statement],
    title: &mut Option<String>,
    description: &mut Option<String>,
    wrapping_width: f64,
    secondary_size: f64,
    limit: usize,
) -> Result<Graph<'a>, String> {
    let mut graph = Graph::core(wrapping_width, limit);
    graph.dir = "TB";
    let mut grid = Grid(vec![Container::default()]);
    let mut stack = vec![0usize];
    let mut ids = BTreeMap::new();
    let mut placed = BTreeSet::new();
    let mut group_ids = BTreeSet::new();
    let mut cells = 0;
    let header = &stmts[0];
    if !matches!(header.text.as_str(), "block" | "block-beta") {
        return Err(header.error("E_SYNTAX", &header.text, "Unexpected block header tokens"));
    }
    for stmt in &stmts[1..] {
        let text = stmt.text.trim_end();
        let keyword = text.split_ascii_whitespace().next().unwrap_or("");
        let current = *stack.last().unwrap();
        let group = current.checked_sub(1);
        if stmt.read_metadata(title, description)? {
            continue;
        }
        if matches!(keyword, "class" | "classDef" | "style" | "linkStyle") {
            graph.styles.declaration(keyword, text, stmt)?;
            continue;
        }
        if keyword == "columns" {
            let raw = text[keyword.len()..].trim();
            grid.0[current].columns = if raw == "auto" {
                0
            } else {
                raw.parse::<usize>()
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or_else(|| {
                        stmt.error(
                            "E_SYNTAX",
                            text,
                            "Block columns must be a positive integer or auto",
                        )
                    })?
            };
            if grid.0[current].columns > limit / 300 {
                return Err(LIMIT.into());
            }
            continue;
        }
        if text == "end" {
            if stack.len() == 1 {
                return Err(stmt.error("E_SYNTAX", text, "Unexpected block end"));
            }
            stack.pop();
            continue;
        }
        if text == "block" || text.starts_with("block:") {
            let raw = text.strip_prefix("block:").unwrap_or("");
            let len = identifier_len(raw, false);
            if !raw.is_empty() && len == 0 {
                return Err(stmt.error("E_SYNTAX", text, "Expected composite identifier"));
            }
            let (width, tail) = span(&raw[len..], stmt, limit)?;
            if !tail.is_empty() {
                return Err(stmt.error("E_SYNTAX", tail, "Unexpected composite tokens"));
            }
            let id = if raw.is_empty() {
                format!("block_{}", grid.0.len())
            } else {
                raw[..len].into()
            };
            if ids.contains_key(&id) || !group_ids.insert(id.clone()) {
                return Err(stmt.error("E_SYNTAX", text, "Duplicate composite identifier"));
            }
            if stack.len() >= 64 || cells >= limit / 300 {
                return Err(LIMIT.into());
            }
            let index = graph.groups.len();
            graph.groups.push(Group {
                id,
                parent: group,
                root: group.map_or(index, |p| graph.groups[p].root),
                depth: stack.len(),
                ..Group::default()
            });
            grid.0[current].cells.push(Cell {
                item: Item::Group(index),
                span: width,
            });
            grid.0.push(Container::default());
            stack.push(index + 1);
            cells += 1;
            continue;
        }
        let mut rest = text;
        let mut previous = None;
        while !rest.is_empty() {
            if cells >= limit / 300
                || graph.nodes.len() >= limit / 300
                || graph.edges.len() >= limit / 300
            {
                return Err(LIMIT.into());
            }
            let mut relation = None;
            if let Some(from) = previous {
                if let Some(op) = EDGE_OPS.iter().copied().find(|op| rest.starts_with(op)) {
                    rest = rest[op.len()..].trim_start();
                    let mut label = "";
                    if let Some(tail) = rest.strip_prefix('|') {
                        let Some((value, tail)) = tail.split_once('|') else {
                            return Err(stmt.error("E_SYNTAX", rest, "Unclosed edge label"));
                        };
                        label = value;
                        rest = tail.trim_start();
                    }
                    relation = Some((from, op, label));
                } else if let Some(tail) = rest.strip_prefix("--") {
                    let Some(pos) = scanner::outside(tail, |s| s.starts_with("-->")) else {
                        return Err(stmt.error("E_SYNTAX", rest, "Unclosed block edge label"));
                    };
                    relation = Some((from, "-->", &tail[..pos]));
                    rest = tail[pos + 3..].trim_start();
                }
            }
            if relation.is_none() && (identifier_len(rest, false) == 5 && rest.starts_with("space"))
            {
                let (width, tail) = span(&rest[5..], stmt, limit)?;
                grid.0[current].cells.push(Cell {
                    item: Item::Space,
                    span: width,
                });
                cells += 1;
                rest = tail.trim_start();
                previous = None;
                continue;
            }
            let token = rest;
            let (index, tail) = parse_node(
                rest,
                stmt,
                &mut graph.styles,
                group,
                &mut graph.nodes,
                &mut ids,
            )?;
            if group_ids.contains(&graph.nodes[index].id) {
                return Err(stmt.error(
                    "E_UNSUPPORTED",
                    token,
                    "Connections to composite blocks are unsupported",
                ));
            }
            let (width, tail) = span(tail, stmt, limit)?;
            if placed.insert(index) {
                grid.0[current].cells.push(Cell {
                    item: Item::Node(index),
                    span: width,
                });
                cells += 1;
            }
            if let Some((from, op, label)) = relation {
                let label = scanner::label(label, stmt, token)?;
                let pill = if label.is_empty() {
                    None
                } else {
                    let pill = Pill::new(
                        &label,
                        wrapping_width,
                        secondary_size,
                        graph.remaining_lines,
                    )
                    .ok_or(LIMIT)?;
                    graph.remaining_lines -= pill.lines.len();
                    Some(pill)
                };
                graph.connect(from, index, op);
                graph.edges.last_mut().unwrap().3 = pill;
            }
            rest = tail;
            previous = Some(index);
        }
    }
    if stack.len() != 1 {
        return Err(header.error("E_SYNTAX", "", "Unclosed composite block"));
    }
    graph.block = Some(grid);
    Ok(graph)
}

impl Grid {
    pub(super) fn place(
        self,
        nodes: &mut [Node],
        groups: &mut [Group],
        gaps: (f64, f64),
        limit: usize,
    ) -> Result<Vec<usize>, String> {
        // Measure children before parents; no arrays are allocated from authored column counts.
        let gap = gaps.0.max(gaps.1).max(32.).ceil();
        if !gap.is_finite() || gap > f64::from(i32::MAX / 16) {
            return Err(LIMIT.into());
        }
        let gap = gap as i64;
        let mut work = limit;
        for (container_index, container) in self.0.iter().enumerate().rev() {
            let columns = if container.columns == 0 {
                container.cells.iter().map(|c| c.span).sum::<usize>().max(1)
            } else {
                container.columns
            };
            let mut cell_width = 88i64;
            let mut row_height = 40i64;
            for cell in &container.cells {
                work = work.checked_sub(1).ok_or(LIMIT)?;
                let (w, h) = match cell.item {
                    Item::Node(i) => (nodes[i].w, nodes[i].h),
                    Item::Group(i) => (groups[i].bounds[2], groups[i].bounds[3]),
                    Item::Space => (0, 0),
                };
                let span = cell.span.min(columns) as i64;
                cell_width = cell_width.max((i64::from(w) + span - 1 - gap * (span - 1)) / span);
                row_height = row_height.max(i64::from(h));
            }
            let (mut col, mut row) = (0, 0);
            let mut bounds = (0, 0);
            for cell in &container.cells {
                let span = cell.span.min(columns);
                if col + span > columns {
                    col = 0;
                    row += 1;
                }
                let x = col as i64 * (cell_width + gap);
                let y = row * (row_height + gap);
                let w = span as i64 * (cell_width + gap) - gap;
                let h = row_height;
                if (x + w).max(y + h) > i64::from(i32::MAX / 16) {
                    return Err(LIMIT.into());
                }
                let (x, y, w, h) = (x as i32, y as i32, w as i32, h as i32);
                match cell.item {
                    Item::Node(i) => {
                        nodes[i].x = x;
                        nodes[i].y = y + (h - nodes[i].h) / 2;
                        nodes[i].w = w;
                    }
                    Item::Group(i) => {
                        groups[i].bounds[0] = x;
                        groups[i].bounds[1] = y;
                        groups[i].bounds[2] = w;
                    }
                    Item::Space => {}
                }
                bounds.0 = bounds.0.max(x + w);
                bounds.1 = bounds.1.max(y + h);
                col += span;
            }
            if container_index > 0 {
                groups[container_index - 1].bounds[2] = bounds.0 + 48;
                groups[container_index - 1].bounds[3] = bounds.1 + 80;
            }
        }
        // Convert local coordinates to absolute positions in parent-before-child order.
        for (container_index, container) in self.0.iter().enumerate() {
            let (dx, dy) = if container_index == 0 {
                (0, 0)
            } else {
                let g = &groups[container_index - 1];
                (g.bounds[0] + 24, g.bounds[1] + 56)
            };
            for cell in &container.cells {
                work = work.checked_sub(1).ok_or(LIMIT)?;
                match cell.item {
                    Item::Node(i) => {
                        nodes[i].x += dx;
                        nodes[i].y += dy;
                    }
                    Item::Group(i) => {
                        groups[i].bounds[0] += dx;
                        groups[i].bounds[1] += dy;
                    }
                    Item::Space => {}
                }
            }
        }
        Ok((0..groups.len()).collect())
    }
}

// A grid has connections along both axes, unlike a graph with one rank direction.
// Route each direction together to retain parallel-edge lanes and label clearance.
pub(super) fn routes(
    nodes: &[Node],
    groups: &[Group],
    edges: &[super::Edge<'_>],
    pairs: &BTreeMap<(usize, usize), usize>,
    edge_id: fn(usize) -> String,
    limit: usize,
) -> Option<super::route::Routes> {
    let mut result = super::route::Routes {
        paths: vec![Vec::new(); edges.len()],
        labels: BTreeMap::new(),
        intersection: None,
    };
    let direction = |a: usize, b: usize| {
        let (a, b) = (&nodes[a], &nodes[b]);
        let horizontal = a.x + a.w <= b.x || b.x + b.w <= a.x;
        (horizontal, b.center(horizontal) < a.center(horizontal))
    };
    for axes in [(true, false), (true, true), (false, false), (false, true)] {
        let indices: Vec<_> = edges
            .iter()
            .enumerate()
            .filter_map(|(i, e)| (direction(e.0, e.1) == axes).then_some(i))
            .collect();
        if indices.is_empty() {
            continue;
        }
        let selected: Vec<_> = indices.iter().map(|&i| edges[i].clone()).collect();
        let routed = super::route::waypoints(
            nodes,
            groups,
            &selected,
            pairs,
            &[],
            axes,
            edge_id,
            limit / 4,
        )?;
        for (local, path) in routed.paths.into_iter().enumerate() {
            result.paths[indices[local]] = path;
        }
        for ((local, slot), bounds) in routed.labels {
            result.labels.insert((indices[local], slot), bounds);
        }
        result.intersection = result.intersection.or(routed.intersection);
    }
    Some(result)
}
