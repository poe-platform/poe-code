use super::{
    Graph, Node, Pill, Shape, Statement,
    card::Member,
    scanner::{label, outside, strip_quotes},
};
use std::collections::BTreeMap;

pub(super) fn parse(
    lines: &[Statement],
    title: &mut Option<String>,
    description: &mut Option<String>,
    wrapping: f64,
    secondary: f64,
    limit: usize,
) -> Result<Graph<'static>, String> {
    let mut graph = Graph::core(wrapping, limit);
    graph.dir = "TB";
    let header = &lines[0];
    if header.text != "requirementDiagram" {
        return Err(header.error(
            "E_SYNTAX",
            &header.text,
            "Expected requirementDiagram on its own line",
        ));
    }
    let mut ids = BTreeMap::new();
    let mut active = None::<(usize, &Statement, bool)>;
    let mut fields = BTreeMap::new();
    let mut relations = Vec::new();
    for stmt in &lines[1..] {
        let text = stmt.text.trim_end();
        let syntax = |message: &str| stmt.error("E_SYNTAX", text, message);
        if let Some((index, _, element)) = active {
            if text == "}" {
                for (key, caption) in [
                    ("id", "ID"),
                    ("text", "Text"),
                    ("risk", "Risk"),
                    ("verifymethod", "Verification"),
                    ("type", "Type"),
                    ("docref", "Doc Ref"),
                ] {
                    if let Some(value) = fields.remove(key) {
                        let (rows, _) = super::text_block(
                            &format!("{caption}: {value}"),
                            secondary,
                            false,
                            wrapping,
                            graph.remaining_lines,
                        )
                        .ok_or("mmdc: E_LIMIT: Render work budget exceeded\n")?;
                        graph.remaining_lines -= rows.len();
                        graph.nodes[index]
                            .attributes
                            .extend(rows.into_iter().map(|name| Member {
                                name,
                                kind: String::new(),
                                badge: None,
                            }));
                    }
                }
                active = None;
                continue;
            }
            let (key, raw) = text
                .split_once(':')
                .ok_or_else(|| syntax("Expected a requirement field"))?;
            let key = key.trim_ascii().to_ascii_lowercase();
            if !(if element {
                matches!(key.as_str(), "type" | "docref")
            } else {
                matches!(key.as_str(), "id" | "text" | "risk" | "verifymethod")
            }) {
                return Err(syntax("Invalid field for this requirement or element"));
            }
            let mut value = label(raw, stmt, text)?;
            if matches!(key.as_str(), "risk" | "verifymethod") {
                value = value.to_ascii_lowercase();
                let valid = if key == "risk" {
                    matches!(value.as_str(), "low" | "medium" | "high")
                } else {
                    matches!(
                        value.as_str(),
                        "analysis" | "inspection" | "test" | "demonstration"
                    )
                };
                if !valid {
                    return Err(syntax("Invalid requirement risk or verification method"));
                }
                value[..1].make_ascii_uppercase();
            }
            // Mermaid 13 keeps the first occurrence of a field.
            fields.entry(key).or_insert(value);
            continue;
        }
        if stmt.read_metadata(title, description)? {
            continue;
        }
        let word = text.split_ascii_whitespace().next().unwrap_or("");
        let body = text[word.len()..].trim_ascii();
        if word.eq_ignore_ascii_case("direction") {
            graph.dir = match body {
                "TB" => "TB",
                "BT" => "BT",
                "LR" => "LR",
                "RL" => "RL",
                _ => return Err(syntax("Invalid requirement diagram direction")),
            };
            continue;
        }
        if let Some(raw) = body.strip_suffix('{') {
            let kind = match word.to_ascii_lowercase().as_str() {
                "requirement" => "Requirement",
                "functionalrequirement" => "Functional Requirement",
                "interfacerequirement" => "Interface Requirement",
                "performancerequirement" => "Performance Requirement",
                "physicalrequirement" => "Physical Requirement",
                "designconstraint" => "Design Constraint",
                "element" => "Element",
                _ => return Err(syntax("Invalid requirement declaration")),
            };
            let id = label(raw, stmt, text)?;
            if id.is_empty() {
                return Err(syntax("Missing requirement name"));
            }
            if ids.contains_key(&id) {
                return Err(syntax("Duplicate requirement name"));
            }
            if graph.nodes.len() >= limit / 300 {
                return Err("mmdc: E_LIMIT: Node limit exceeded\n".into());
            }
            let index = graph.nodes.len();
            ids.insert(id.clone(), index);
            graph.nodes.push(Node {
                id: id.clone(),
                label: id,
                shape: Shape::Class,
                order: index,
                stereotype: format!("<<{kind}>>"),
                ..Default::default()
            });
            active = Some((index, stmt, kind == "Element"));
            continue;
        }
        let at = outside(text, |s| s.starts_with("<-") || s.starts_with('-'))
            .ok_or_else(|| syntax("Invalid requirement relationship"))?;
        let reverse = text[at..].starts_with("<-");
        let tail = text[at + if reverse { 2 } else { 1 }..].trim_ascii();
        let end = tail
            .find('-')
            .ok_or_else(|| syntax("Missing relationship arrow"))?;
        let kind = tail[..end].trim_ascii();
        if ![
            "contains",
            "copies",
            "derives",
            "satisfies",
            "verifies",
            "refines",
            "traces",
        ]
        .contains(&kind)
        {
            return Err(syntax("Unknown requirement relationship"));
        }
        let right = tail[end..]
            .strip_prefix(if reverse { "-" } else { "->" })
            .ok_or_else(|| syntax("Invalid relationship arrow"))?;
        let left = strip_quotes(&text[..at]);
        let right = strip_quotes(right);
        if left.is_empty() || right.is_empty() {
            return Err(syntax("Missing relationship endpoint"));
        }
        if relations.len() >= limit / 300 {
            return Err("mmdc: E_LIMIT: Edge limit exceeded\n".into());
        }
        relations.push((
            stmt,
            if reverse { right } else { left },
            if reverse { left } else { right },
            kind,
        ));
    }
    if let Some((_, stmt, _)) = active {
        return Err(stmt.error("E_SYNTAX", &stmt.text, "Unclosed requirement declaration"));
    }
    for (stmt, from, to, kind) in relations {
        let (Some(&from), Some(&to)) = (ids.get(from), ids.get(to)) else {
            return Err(stmt.error(
                "E_SYNTAX",
                &stmt.text,
                "Unknown requirement relationship endpoint",
            ));
        };
        let label = Pill::new(
            &format!("<<{kind}>>"),
            wrapping,
            secondary,
            graph.remaining_lines,
        )
        .ok_or("mmdc: E_LIMIT: Render work budget exceeded\n")?;
        graph.remaining_lines -= label.lines.len();
        graph.connect(
            from,
            to,
            if kind == "contains" {
                "contains"
            } else {
                "..o"
            },
        );
        graph.edges.last_mut().unwrap().3 = Some(label);
    }
    Ok(graph)
}

pub(super) fn paint_contains(
    (x, y): (f64, f64),
    angle: f64,
    (edge, color): (&str, [u8; 4]),
    svg: &mut String,
    paint: &mut Vec<super::raster::Paint>,
) {
    use std::fmt::Write;
    let (sin, cos) = angle.sin_cos();
    let circle = (0..=32)
        .map(|i| {
            let angle = f64::from(i) * std::f64::consts::TAU / 32.;
            (-6. + 6. * angle.cos(), 6. * angle.sin())
        })
        .collect();
    for points in [
        circle,
        vec![(-12., 0.), (0., 0.)],
        vec![(-6., -6.), (-6., 6.)],
    ] {
        paint.push(super::raster::Paint::Path {
            points: points
                .into_iter()
                .map(|(a, b)| (x + a * cos - b * sin, y + a * sin + b * cos))
                .collect(),
            fill: None,
            stroke: color,
            width: 1.5,
            dashed: false,
        });
    }
    let degrees = super::route::hundredth(angle.to_degrees());
    write!(svg,r#"<g class="requirement-contains" transform="translate({x}, {y}) rotate({degrees})"><circle cx="-6" cy="0" r="6" fill="none" stroke="{edge}" stroke-width="1.5"/><path d="M -12 0 H 0 M -6 -6 V 6" fill="none" stroke="{edge}" stroke-width="1.5"/></g>"#).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forward_references_quoted_names_and_reverse_arrows_keep_their_endpoints() {
        let source = "requirementDiagram\n\"test element\" - satisfies -> req\nreq <- verifies - \"test element\"\nreq-contains->req\nrequirement req {\ntext: first\ntext: ignored\n}\nelement \"test element\" {\ntype: simulation\n}";
        let mut metadata =
            super::super::source::Metadata::frontmatter(&mut source.to_owned()).unwrap();
        let scanned = super::super::scanner::scan(source, &mut metadata, 65536).unwrap();
        let graph = parse(&scanned, &mut None, &mut None, 200., 13., 65536).unwrap();
        let endpoints: Vec<_> = graph
            .edges
            .iter()
            .map(|(a, b, _, _)| (graph.nodes[*a].id.as_str(), graph.nodes[*b].id.as_str()))
            .collect();
        assert_eq!(
            endpoints,
            [
                ("test element", "req"),
                ("test element", "req"),
                ("req", "req")
            ]
        );
        assert_eq!(graph.nodes[0].attributes.len(), 1);
        assert_eq!(graph.nodes[0].attributes[0].name, "Text: first");
    }
}
