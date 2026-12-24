use super::{Graph, Group, Node, Pill, Shape, Statement, scanner};
use std::collections::BTreeMap;

// C4's comma-separated macro arguments may contain quoted commas and parentheses.
fn call<'a>(text: &'a str, stmt: &Statement) -> Result<(&'a str, Vec<&'a str>, bool), String> {
    let invalid = || stmt.error("E_SYNTAX", text, "Expected a C4 macro call");
    let (name, rest) = text.split_once('(').ok_or_else(invalid)?;
    let mut args = Vec::new();
    let mut start = 0;
    let mut quote = None;
    let mut chars = rest.char_indices();
    while let Some((i, c)) = chars.next() {
        if let Some(q) = quote {
            if c == '\\' {
                chars.next();
            } else if c == q {
                quote = None;
            }
        } else {
            match c {
                '"' | '\'' => quote = Some(c),
                ',' | ')' => {
                    args.push(rest[start..i].trim());
                    start = i + 1;
                    if c == ')' {
                        let tail = rest[start..].trim();
                        return match tail {
                            "" | "{" => Ok((name.trim(), args, tail == "{")),
                            _ => Err(invalid()),
                        };
                    }
                }
                '(' => return Err(invalid()),
                _ => {}
            }
        }
    }
    Err(invalid())
}

fn arguments(
    args: &[&str],
    names: &[&str],
    required: usize,
    stmt: &Statement,
) -> Result<Vec<String>, String> {
    let mut values = vec![String::new(); names.len()];
    let mut seen = vec![false; names.len()];
    for (position, raw) in args.iter().enumerate() {
        let (index, raw) = if let Some(named) = raw.strip_prefix('$') {
            let (key, value) = named.split_once('=').ok_or_else(|| {
                stmt.error("E_SYNTAX", &stmt.text, "Expected a named C4 argument")
            })?;
            let index = names
                .iter()
                .position(|name| *name == key.trim())
                .ok_or_else(|| {
                    stmt.error("E_UNSUPPORTED", &stmt.text, "Unsupported named C4 argument")
                })?;
            (index, value.trim())
        } else {
            (position, *raw)
        };
        if index >= names.len() || seen[index] {
            return Err(stmt.error("E_SYNTAX", &stmt.text, "Unexpected or repeated C4 argument"));
        }
        seen[index] = true;
        values[index] = scanner::label(raw, stmt, &stmt.text)?;
    }
    if seen[..required].iter().any(|v| !v) || values[..required].iter().any(String::is_empty) {
        return Err(stmt.error("E_SYNTAX", &stmt.text, "Missing required C4 argument"));
    }
    Ok(values)
}

pub(super) fn parse<'a>(
    lines: &'a [Statement],
    title: &mut Option<String>,
    description: &mut Option<String>,
    wrapping: f64,
    secondary: f64,
    limit: usize,
) -> Result<Graph<'a>, String> {
    let mut graph = Graph::core(wrapping, limit);
    let mut ids = BTreeMap::new();
    let mut current = None::<usize>;
    let mut relations = Vec::new();
    let dynamic = lines[0].text.trim() == "C4Dynamic";
    for stmt in &lines[1..] {
        let text = stmt.text.trim();
        if stmt.read_metadata(title, description)? {
            continue;
        }
        if text == "}" {
            let index = current
                .ok_or_else(|| stmt.error("E_SYNTAX", text, "Unexpected C4 boundary end"))?;
            current = graph.groups[index].parent;
            continue;
        }
        let (name, args, block) = call(text, stmt)?;
        let boundary = matches!(
            name,
            "Boundary"
                | "Enterprise_Boundary"
                | "System_Boundary"
                | "Container_Boundary"
                | "Deployment_Node"
                | "Node"
                | "Node_L"
                | "Node_R"
        );
        if block != boundary {
            return Err(stmt.error(
                "E_SYNTAX",
                text,
                "C4 boundaries require a block; elements and relations do not",
            ));
        }
        if boundary {
            if graph.groups.len() >= limit / 300 {
                return Err("mmdc: E_LIMIT: Boundary limit exceeded\n".into());
            }
            let deployment = matches!(name, "Deployment_Node" | "Node" | "Node_L" | "Node_R");
            let slots: &[&str] = if deployment {
                &["alias", "label", "type", "descr"]
            } else {
                &["alias", "label", "type"]
            };
            let values = arguments(&args, slots, 2, stmt)?;
            let id = &values[0];
            if ids.contains_key(id) || graph.groups.iter().any(|g| g.id == *id) {
                return Err(stmt.error("E_SYNTAX", text, "Duplicate C4 alias"));
            }
            let kind = if !values[2].is_empty() {
                values[2].as_str()
            } else {
                match name {
                    "Enterprise_Boundary" => "ENTERPRISE",
                    "System_Boundary" => "SYSTEM",
                    "Container_Boundary" => "CONTAINER",
                    _ => "",
                }
            };
            let mut label = values[1].clone();
            if !kind.is_empty() {
                label.push_str(&format!(" [{kind}]"));
            }
            if deployment && !values[3].is_empty() {
                label.push_str(&format!(" {}", values[3]));
            }
            let index = graph.groups.len();
            graph.groups.push(Group {
                id: id.clone(),
                label,
                parent: current,
                root: current.map_or(index, |p| graph.groups[p].root),
                depth: current.map_or(1, |p| graph.groups[p].depth + 1),
                ..Default::default()
            });
            current = Some(index);
            continue;
        }
        if matches!(
            name,
            "Rel"
                | "BiRel"
                | "Rel_Back"
                | "Rel_U"
                | "Rel_Up"
                | "Rel_D"
                | "Rel_Down"
                | "Rel_L"
                | "Rel_Left"
                | "Rel_R"
                | "Rel_Right"
        ) {
            if relations.len() >= limit / 300 {
                return Err("mmdc: E_LIMIT: Edge limit exceeded\n".into());
            }
            let values = arguments(&args, &["from", "to", "label", "techn", "descr"], 3, stmt)?;
            relations.push((stmt, name, values));
            continue;
        }
        let base = name.strip_suffix("_Ext").unwrap_or(name);
        let (kind, technology) = match base {
            "Person" => ("Person", false),
            "System" | "SystemDb" | "SystemQueue" => ("Software System", false),
            "Container" | "ContainerDb" | "ContainerQueue" => ("Container", true),
            "Component" | "ComponentDb" | "ComponentQueue" => ("Component", true),
            _ => return Err(stmt.error("E_UNSUPPORTED", text, "Unsupported C4 macro")),
        };
        let slots: &[&str] = if technology {
            &["alias", "label", "techn", "descr"]
        } else {
            &["alias", "label", "descr"]
        };
        let values = arguments(&args, slots, 2, stmt)?;
        let id = &values[0];
        if ids.contains_key(id) || graph.groups.iter().any(|g| g.id == *id) {
            return Err(stmt.error("E_SYNTAX", text, "Duplicate C4 alias"));
        }
        if graph.nodes.len() >= limit / 300 {
            return Err("mmdc: E_LIMIT: Node limit exceeded\n".into());
        }
        let stereotype = if technology && !values[2].is_empty() {
            format!("[{kind}: {}]", values[2])
        } else {
            format!("[{kind}]")
        };
        let mut label = format!("{}\n{stereotype}", values[1]);
        let descr = &values[if technology { 3 } else { 2 }];
        if !descr.is_empty() {
            label.push_str(&format!("\n{descr}"));
        }
        let index = graph.nodes.len();
        ids.insert(id.clone(), index);
        graph.nodes.push(Node {
            id: id.clone(),
            label,
            group: current,
            order: index,
            shape: if base.ends_with("Db") {
                Shape::Cylinder
            } else {
                Shape::Rounded
            },
            accent: name.ends_with("_Ext"),
            ..Default::default()
        });
    }
    if current.is_some() {
        let stmt = lines.last().unwrap();
        return Err(stmt.error("E_SYNTAX", &stmt.text, "Unclosed C4 boundary"));
    }
    if graph.nodes.is_empty() {
        return Err("mmdc: E_SYNTAX: C4 diagram requires elements\n".into());
    }
    for (i, (stmt, name, values)) in relations.iter().enumerate() {
        let lookup = |id: &str| {
            ids.get(id).copied().ok_or_else(|| {
                stmt.error("E_SYNTAX", &stmt.text, "Unknown C4 relationship endpoint")
            })
        };
        let (mut from, mut to) = (lookup(&values[0])?, lookup(&values[1])?);
        if *name == "Rel_Back" {
            std::mem::swap(&mut from, &mut to);
        }
        graph.connect(from, to, if *name == "BiRel" { "<-->" } else { "-->" });
        let mut label = if dynamic {
            format!("{}: {}", i + 1, values[2])
        } else {
            values[2].clone()
        };
        if !values[3].is_empty() {
            label.push_str(&format!("\n[{}]", values[3]));
        }
        let pill = Pill::new(&label, wrapping, secondary, graph.remaining_lines)
            .ok_or("mmdc: E_LIMIT: Render work budget exceeded\n")?;
        graph.remaining_lines -= pill.lines.len();
        graph.edges.last_mut().unwrap().3 = Some(pill);
    }
    Ok(graph)
}
