use super::raster::{BoxStyle, Paint};
use super::{Scene, Shape, esc, measure, nonnegative_number, scanner::Statement};
use std::collections::{BTreeMap, VecDeque};
use std::fmt::Write;

struct Node {
    label: String,
    incoming: f64,
    outgoing: f64,
    links: Vec<usize>,
    indegree: usize,
    rank: usize,
}
struct Link {
    source: usize,
    target: usize,
    value: f64,
}
pub struct Sankey {
    nodes: Vec<Node>,
    links: Vec<Link>,
}

impl Sankey {
    pub fn parse(
        statements: &[Statement],
        limit: usize,
        check: &mut impl FnMut() -> Result<(), String>,
    ) -> Result<Self, String> {
        check()?;
        let Some(header) = statements.first() else {
            return Err("mmdc: E_SYNTAX: Sankey source is empty\n".into());
        };
        if !matches!(header.text.as_str(), "sankey" | "sankey-beta") {
            return Err(header.error("E_SYNTAX", &header.text, "Invalid Sankey header"));
        }
        let mut chart = Self {
            nodes: Vec::new(),
            links: Vec::new(),
        };
        let mut ids = BTreeMap::new();
        let mut remaining = limit.min(1_048_576);
        for stmt in &statements[1..] {
            check()?;
            remaining = remaining
                .checked_sub(stmt.text.len())
                .ok_or("mmdc: E_LIMIT: Sankey input limit exceeded\n")?;
            let fail = |message| stmt.error("E_SYNTAX", &stmt.text, message);
            let fields =
                csv(&stmt.text).ok_or_else(|| fail("Expected source,target,value CSV row"))?;
            let value: f64 = fields[2]
                .trim()
                .parse()
                .map_err(|_| fail("Sankey values must be finite nonnegative numbers"))?;
            if !value.is_finite() || value < 0. {
                return Err(fail("Sankey values must be finite nonnegative numbers"));
            }
            if chart.links.len() >= (limit / 2048).min(4096) {
                return Err(stmt.error("E_LIMIT", &stmt.text, "Sankey link limit exceeded"));
            }
            let mut endpoints = [0; 2];
            for (i, label) in fields[..2].iter().enumerate() {
                let label = label.trim();
                if label.is_empty() {
                    return Err(fail("Sankey node labels must not be empty"));
                }
                super::scanner::check_label(label, stmt, &stmt.text)?;
                let next = chart.nodes.len();
                let index = *ids.entry(label.to_owned()).or_insert(next);
                if index == next {
                    if next >= (limit / 512).min(1024) {
                        return Err(stmt.error(
                            "E_LIMIT",
                            &stmt.text,
                            "Sankey node limit exceeded",
                        ));
                    }
                    chart.nodes.push(Node {
                        label: label.into(),
                        incoming: 0.,
                        outgoing: 0.,
                        links: Vec::new(),
                        indegree: 0,
                        rank: 0,
                    });
                }
                endpoints[i] = index;
            }
            let [source, target] = endpoints;
            chart.nodes[source].outgoing += value;
            chart.nodes[target].incoming += value;
            if !chart.nodes[source].outgoing.is_finite()
                || !chart.nodes[target].incoming.is_finite()
            {
                return Err(fail("Sankey total exceeds numeric range"));
            }
            chart.nodes[source].links.push(chart.links.len());
            chart.nodes[target].indegree += 1;
            chart.links.push(Link {
                source,
                target,
                value,
            });
        }
        if chart.links.is_empty() {
            return Err(header.error(
                "E_SYNTAX",
                &header.text,
                "Sankey requires at least one CSV row",
            ));
        }
        let mut ready: VecDeque<_> = chart
            .nodes
            .iter()
            .enumerate()
            .filter(|(_, n)| n.indegree == 0)
            .map(|(i, _)| i)
            .collect();
        let mut visited = 0;
        while let Some(source) = ready.pop_front() {
            check()?;
            visited += 1;
            let rank = chart.nodes[source].rank + 1;
            for i in 0..chart.nodes[source].links.len() {
                let target = chart.links[chart.nodes[source].links[i]].target;
                let node = &mut chart.nodes[target];
                node.rank = node.rank.max(rank);
                node.indegree -= 1;
                if node.indegree == 0 {
                    ready.push_back(target);
                }
            }
        }
        if visited != chart.nodes.len() {
            return Err(header.error(
                "E_SYNTAX",
                &header.text,
                "Sankey diagrams cannot have circular links",
            ));
        }
        // Justify sinks at the right edge, including shorter disconnected branches.
        let last = chart.nodes.iter().map(|n| n.rank).max().unwrap();
        for node in &mut chart.nodes {
            if node.links.is_empty() {
                node.rank = last;
            }
        }
        Ok(chart)
    }

    pub fn layout(
        &self,
        theme: &super::config::Theme,
        padding: f64,
        title: Option<&str>,
        mut limit: usize,
        check: &mut impl FnMut() -> Result<(), String>,
    ) -> Result<Scene, String> {
        check()?;
        super::config::charge_attributes(
            &mut limit,
            &[(&theme.font, self.nodes.len() + usize::from(title.is_some()))],
        )?;
        let last = self.nodes.iter().map(|n| n.rank).max().unwrap();
        let mut columns = vec![Vec::new(); last + 1];
        let mut labels = Vec::new();
        let mut maximum = 0_f64;
        for (i, node) in self.nodes.iter().enumerate() {
            check()?;
            columns[node.rank].push(i);
            let value = node.incoming.max(node.outgoing);
            maximum = maximum.max(value);
            labels.push(format!("{} {}", node.label, nonnegative_number(value)));
        }
        // Normalize before summing so very large/small finite flow values stay finite.
        let values: Vec<_> = self
            .nodes
            .iter()
            .map(|n| {
                if maximum > 0. {
                    n.incoming.max(n.outgoing) / maximum
                } else {
                    0.
                }
            })
            .collect();
        let gap = 32.;
        let chart_height = 320_f64.max(columns.iter().map(|c| c.len()).max().unwrap() as f64 * 48.);
        let mut scale = chart_height;
        for column in &columns {
            let sum: f64 = column.iter().map(|&i| values[i]).sum();
            if sum > 0. {
                scale = scale.min((chart_height - gap * (column.len() - 1) as f64) / sum);
            }
        }
        let top = padding + if title.is_some() { 32. } else { 0. };
        let mut positions = vec![[0.; 4]; self.nodes.len()];
        let mut x = padding;
        for column in &columns {
            check()?;
            let used = column.iter().map(|&i| values[i] * scale).sum::<f64>()
                + gap * (column.len() - 1) as f64;
            let mut y = top + (chart_height - used) / 2.;
            let mut label_width = 0_f64;
            for &i in column {
                positions[i] = [x, y, 16., values[i] * scale];
                y += values[i] * scale + gap;
                label_width = label_width.max(measure(&labels[i], 13., false));
            }
            x += 16. + label_width + 96.;
        }
        let width =
            (x - 88. + padding).max(title.map_or(0., |t| measure(t, 16., true) + 2. * padding));
        let height = top + chart_height + padding;
        if !width.is_finite() || !height.is_finite() || width > 100_000. || height > 100_000. {
            return Err("mmdc: E_LIMIT: Sankey dimensions exceed limit\n".into());
        }
        let colors = [
            [78, 121, 167, 255],
            [242, 142, 43, 255],
            [89, 161, 79, 255],
            [176, 122, 161, 255],
            [118, 183, 178, 255],
            [225, 87, 89, 255],
        ];
        let mut scene = Scene {
            width,
            height,
            elements: Vec::new(),
            paint: Vec::new(),
        };
        let mut outgoing = vec![0.; self.nodes.len()];
        let mut incoming = vec![0.; self.nodes.len()];
        for link in &self.links {
            check()?;
            let [sx, sy, sw, _] = positions[link.source];
            let [tx, ty, _, _] = positions[link.target];
            let thickness = if maximum > 0. {
                link.value / maximum * scale
            } else {
                0.
            };
            let a = (sx + sw, sy + outgoing[link.source]);
            let b = (tx, ty + incoming[link.target]);
            outgoing[link.source] += thickness;
            incoming[link.target] += thickness;
            // Fixed sampling keeps work linear and gives SVG, raster and editable scenes the same ribbon.
            let mut points = Vec::with_capacity(34);
            for lower in [false, true] {
                for step in 0..=16 {
                    let t = if lower {
                        (16 - step) as f64 / 16.
                    } else {
                        step as f64 / 16.
                    };
                    let u = 1. - t;
                    let mid = (a.0 + b.0) / 2.;
                    points.push((
                        u * u * u * a.0
                            + 3. * u * u * t * mid
                            + 3. * u * t * t * mid
                            + t * t * t * b.0,
                        a.1 + (b.1 - a.1) * (3. * t * t - 2. * t * t * t)
                            + if lower { thickness.max(1.) } else { 0. },
                    ));
                }
            }
            let [r, g, b, _] = colors[link.source % colors.len()];
            let mut path = String::new();
            for (i, (x, y)) in points.iter().enumerate() {
                write!(path, "{} {x},{y} ", if i == 0 { 'M' } else { 'L' }).unwrap();
            }
            path.push('Z');
            scene.elements.push(format!(r#"<path class="mmdc-sankey-link" data-source="{}" data-target="{}" data-value="{}" d="{path}" fill="rgb({r},{g},{b})" fill-opacity="0.4"/>"#,
                esc(&self.nodes[link.source].label), esc(&self.nodes[link.target].label), nonnegative_number(link.value)));
            scene.paint.push(Paint::Path {
                points,
                fill: Some([r, g, b, 102]),
                stroke: [0; 4],
                width: 0.,
                dashed: false,
            });
        }
        let (text_color, text_rgba) = theme.color("text");
        for (i, bounds) in positions.into_iter().enumerate() {
            check()?;
            let [x, y, w, h] = bounds;
            let [r, g, b, a] = colors[i % colors.len()];
            scene.elements.push(format!(r#"<rect class="mmdc-sankey-node" data-id="{}" x="{x}" y="{y}" width="{w}" height="{h}" fill="rgb({r},{g},{b})"/>"#, esc(&self.nodes[i].label)));
            scene.paint.push(Paint::Box {
                bounds,
                shape: Shape::Rect,
                shadow: None,
                style: BoxStyle {
                    dash: None,
                    fill: [r, g, b, a],
                    border: [0; 4],
                    thickness: 0.,
                    radius: 0.,
                    dashed: false,
                    header: None,
                },
            });
            let start = x + w + 6.;
            let baseline = y + h / 2. + 4.;
            let text = &labels[i];
            scene.elements.push(format!(r#"<text x="{start}" y="{baseline}" fill="{text_color}" font-family="{}" font-size="13" xml:space="preserve">{}</text>"#, theme.font, esc(text)));
            scene.paint.push(Paint::Text {
                mono: false,
                italic: false,
                start,
                baseline,
                size: 13.,
                weight: 400,
                color: text_rgba,
                text: text.clone(),
            });
        }
        if let Some(title) = title {
            let start = (width - measure(title, 16., true)) / 2.;
            let baseline = padding + 16.;
            scene.elements.push(format!(r#"<text x="{start}" y="{baseline}" fill="{text_color}" font-family="{}" font-size="16" font-weight="600">{}</text>"#, theme.font, esc(title)));
            scene.paint.push(Paint::Text {
                mono: false,
                italic: false,
                start,
                baseline,
                size: 16.,
                weight: 600,
                color: text_rgba,
                text: title.into(),
            });
        }
        if scene.elements.iter().map(String::len).sum::<usize>() > limit {
            return Err("mmdc: E_LIMIT: Sankey output limit exceeded\n".into());
        }
        Ok(scene)
    }
}

// CSV uses doubled double quotes, not Mermaid's usual backslash string escapes.
fn csv(row: &str) -> Option<[String; 3]> {
    let mut chars = row.chars().peekable();
    let mut fields: [String; 3] = Default::default();
    for (i, field) in fields.iter_mut().enumerate() {
        while chars.peek().is_some_and(|c| matches!(c, ' ' | '\t')) {
            chars.next();
        }
        if chars.peek() == Some(&'"') {
            chars.next();
            loop {
                match chars.next()? {
                    '"' if chars.peek() == Some(&'"') => {
                        chars.next();
                        field.push('"');
                    }
                    '"' => break,
                    c => field.push(c),
                }
            }
            while chars.peek().is_some_and(|c| matches!(c, ' ' | '\t')) {
                chars.next();
            }
        } else {
            while chars.peek().is_some_and(|c| *c != ',') {
                let c = chars.next()?;
                if c == '"' {
                    return None;
                }
                field.push(c);
            }
        }
        if i < 2 {
            if chars.next() != Some(',') {
                return None;
            }
        } else if chars.next().is_some() {
            return None;
        }
    }
    Some(fields)
}
