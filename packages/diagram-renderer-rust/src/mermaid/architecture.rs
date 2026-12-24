use super::{Graph, Group, Node, Pill, Shape, Statement, scanner};
use std::collections::BTreeMap;

pub(super) struct Connection {
    pub sides: [char; 2],
    pub groups: [bool; 2],
}

struct Cursor<'a> {
    rest: &'a str,
    statement: &'a Statement,
}
impl Cursor<'_> {
    fn error(&self) -> String {
        self.statement.error(
            "E_SYNTAX",
            &self.statement.text,
            "Invalid architecture declaration or connection",
        )
    }
    fn take(&mut self, token: &str) -> bool {
        if let Some(rest) = self.rest.trim_start().strip_prefix(token) {
            self.rest = rest.trim_start();
            true
        } else {
            false
        }
    }
    fn expect(&mut self, token: &str) -> Result<(), String> {
        if self.take(token) {
            Ok(())
        } else {
            Err(self.error())
        }
    }
    fn id(&mut self) -> Result<String, String> {
        let end = self
            .rest
            .bytes()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == b'_')
            .count();
        if end == 0 {
            return Err(self.error());
        }
        let id = self.rest[..end].to_owned();
        self.rest = self.rest[end..].trim_start();
        Ok(id)
    }
    fn text(&mut self, open: &str, close: char) -> Result<Option<String>, String> {
        if !self.take(open) {
            return Ok(None);
        }
        let mut quote = None;
        let mut escaped = false;
        for (i, c) in self.rest.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if let Some(q) = quote {
                if c == '\\' {
                    escaped = true;
                } else if c == q {
                    quote = None;
                }
            } else if c == close {
                let value = scanner::label(&self.rest[..i], self.statement, &self.statement.text)?;
                self.rest = self.rest[i + c.len_utf8()..].trim_start();
                if value.is_empty() {
                    return Err(self.error());
                }
                return Ok(Some(value));
            } else if c == '\'' || c == '"' {
                quote = Some(c);
            }
        }
        Err(self.error())
    }
    fn side(&mut self) -> Result<char, String> {
        let side = self.rest.chars().next().ok_or_else(|| self.error())?;
        if !matches!(side, 'L' | 'R' | 'T' | 'B') {
            return Err(self.error());
        }
        self.rest = self.rest[1..].trim_start();
        Ok(side)
    }
}

pub(super) fn parse(
    lines: &[Statement],
    wrapping: f64,
    secondary: f64,
    limit: usize,
) -> Result<Graph<'static>, String> {
    let mut graph = Graph::core(wrapping, limit);
    if !matches!(lines[0].text.as_str(), "architecture" | "architecture-beta") {
        return Err(lines[0].error(
            "E_SYNTAX",
            &lines[0].text,
            "Expected architecture header on its own line",
        ));
    }
    let mut nodes = BTreeMap::new();
    let mut groups = BTreeMap::new();
    for statement in &lines[1..] {
        let mut cursor = Cursor {
            rest: &statement.text,
            statement,
        };
        let first = cursor.id()?;
        if first == "align" {
            return Err(statement.error(
                "E_UNSUPPORTED",
                &statement.text,
                "Architecture alignment directives are unsupported",
            ));
        }
        if matches!(first.as_str(), "service" | "group" | "junction") {
            let id = cursor.id()?;
            if nodes.contains_key(&id) || groups.contains_key(&id) {
                return Err(cursor.error());
            }
            let icon = if first == "junction" {
                None
            } else {
                cursor.text("(", ')')?
            };
            if icon.as_deref().is_some_and(|icon| {
                !matches!(
                    icon,
                    "database" | "disk" | "server" | "internet" | "cloud" | "blank" | "unknown"
                )
            }) {
                return Err(statement.error(
                    "E_UNSUPPORTED",
                    &statement.text,
                    "Architecture external icon packs are unsupported",
                ));
            }
            let icon_text = if first == "service" && icon.is_none() {
                if cursor.rest.starts_with('"') {
                    cursor.text("\"", '"')?
                } else if cursor.rest.starts_with('\'') {
                    cursor.text("'", '\'')?
                } else {
                    None
                }
            } else {
                None
            };
            let label = if first == "junction" {
                None
            } else {
                cursor.text("[", ']')?
            };
            let parent = if cursor.rest.is_empty() {
                None
            } else {
                if cursor.id()? != "in" {
                    return Err(cursor.error());
                }
                let name = cursor.id()?;
                Some(*groups.get(&name).ok_or_else(|| cursor.error())?)
            };
            if !cursor.rest.is_empty() {
                return Err(cursor.error());
            }
            if nodes.len() + groups.len() >= limit / 300 {
                return Err("mmdc: E_LIMIT: Node limit exceeded\n".into());
            }
            if first == "group" {
                let index = graph.groups.len();
                groups.insert(id.clone(), index);
                let label = label.unwrap_or_else(|| id.clone());
                let depth = parent.map_or(1, |p| graph.groups[p].depth + 1);
                if depth > 128 {
                    return Err("mmdc: E_LIMIT: Nesting depth limit exceeded\n".into());
                }
                graph.groups.push(Group {
                    id,
                    label: icon.map_or_else(|| label.clone(), |icon| format!("{label} ({icon})")),
                    parent,
                    depth,
                    root: parent.map_or(index, |p| graph.groups[p].root),
                    ..Default::default()
                });
            } else {
                let shape = if first == "junction" {
                    Shape::StateStart
                } else {
                    match icon.as_deref() {
                        Some("database" | "disk") => Shape::Cylinder,
                        Some("internet") => Shape::Circle,
                        Some("server") => Shape::Subroutine,
                        _ => Shape::Rounded,
                    }
                };
                let mut label = if first == "junction" {
                    String::new()
                } else {
                    label.unwrap_or_else(|| id.clone())
                };
                if let Some(caption) = icon_text.or_else(|| icon.map(|i| format!("({i})"))) {
                    label.push('\n');
                    label.push_str(&caption);
                }
                let index = graph.nodes.len();
                nodes.insert(id.clone(), index);
                graph.nodes.push(Node {
                    id,
                    label,
                    shape,
                    group: parent,
                    order: index,
                    ..Default::default()
                });
            }
            continue;
        }
        let from = *nodes.get(&first).ok_or_else(|| cursor.error())?;
        let source_group = cursor.take("{group}");
        cursor.expect(":")?;
        let source_side = cursor.side()?;
        let start = cursor.take("<") || cursor.take(">");
        let label = if cursor.take("--") {
            None
        } else {
            cursor.expect("-")?;
            let label = cursor.text("[", ']')?.ok_or_else(|| cursor.error())?;
            cursor.expect("-")?;
            Some(label)
        };
        let end = cursor.take(">") || cursor.take("<");
        let target_side = cursor.side()?;
        cursor.expect(":")?;
        let to = *nodes.get(&cursor.id()?).ok_or_else(|| cursor.error())?;
        let target_group = cursor.take("{group}");
        if !cursor.rest.is_empty() {
            return Err(cursor.error());
        }
        let a = graph.nodes[from].group;
        let b = graph.nodes[to].group;
        if (source_group && (a.is_none() || a == b)) || (target_group && (b.is_none() || a == b)) {
            return Err(cursor.error());
        }
        if graph.edges.len() >= limit / 300 {
            return Err("mmdc: E_LIMIT: Edge limit exceeded\n".into());
        }
        if graph.edges.is_empty() {
            graph.dir = match source_side {
                'L' => "RL",
                'T' => "BT",
                'B' => "TB",
                _ => "LR",
            };
        }
        graph.connect(
            from,
            to,
            match (start, end) {
                (true, true) => "<-->",
                (true, false) => "<--",
                (false, true) => "-->",
                _ => "--",
            },
        );
        graph.connections.push(Connection {
            sides: [source_side, target_side],
            groups: [source_group, target_group],
        });
        if let Some(label) = label {
            let pill = Pill::new(&label, wrapping, secondary, graph.remaining_lines)
                .ok_or("mmdc: E_LIMIT: Render work budget exceeded\n")?;
            graph.remaining_lines -= pill.lines.len();
            graph.edges.last_mut().unwrap().3 = Some(pill);
        }
    }
    if graph.nodes.is_empty() {
        return Err(lines[0].error(
            "E_SYNTAX",
            &lines[0].text,
            "Architecture requires services or junctions",
        ));
    }
    Ok(graph)
}

pub(super) fn route(
    source: super::route::Point,
    target: super::route::Point,
    nodes: &[Node],
    work: &mut usize,
) -> Option<Vec<super::route::Point>> {
    let mut xs = vec![(source.0 + target.0) / 2.];
    let mut ys = vec![(source.1 + target.1) / 2.];
    for node in nodes {
        *work = work.checked_sub(1)?;
        xs.extend([f64::from(node.x) - 24., f64::from(node.x + node.w) + 24.]);
        ys.extend([f64::from(node.y) - 24., f64::from(node.y + node.h) + 24.]);
    }
    let mut best = None;
    let mut distance = f64::INFINITY;
    for i in 0..xs.len() + ys.len() + 2 {
        let points = if i == 0 {
            vec![source, (target.0, source.1), target]
        } else if i == 1 {
            vec![source, (source.0, target.1), target]
        } else if i < xs.len() + 2 {
            vec![source, (xs[i - 2], source.1), (xs[i - 2], target.1), target]
        } else {
            vec![
                source,
                (source.0, ys[i - xs.len() - 2]),
                (target.0, ys[i - xs.len() - 2]),
                target,
            ]
        };
        let mut length = 0.;
        let mut blocked = false;
        for pair in points.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            length += (a.0 - b.0).abs() + (a.1 - b.1).abs();
            for node in nodes {
                *work = work.checked_sub(1)?;
                let left = f64::from(node.x) - 4.;
                let right = f64::from(node.x + node.w) + 4.;
                let top = f64::from(node.y) - 4.;
                let bottom = f64::from(node.y + node.h) + 4.;
                if if a.0 == b.0 {
                    a.0 > left && a.0 < right && a.1.max(b.1) > top && a.1.min(b.1) < bottom
                } else {
                    a.1 > top && a.1 < bottom && a.0.max(b.0) > left && a.0.min(b.0) < right
                } {
                    blocked = true;
                    break;
                }
            }
            if blocked {
                break;
            }
        }
        if !blocked && length < distance {
            best = Some(points);
            distance = length;
        }
    }
    best
}
