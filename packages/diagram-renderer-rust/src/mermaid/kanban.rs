use super::{
    Scene, Shape, esc,
    raster::{BoxStyle, Paint},
    scanner::{self, Statement},
    text_block,
};
use crate::theme::Theme;
use config_mutations_rust::{value::Value, yaml};
use std::collections::BTreeSet;

struct Item {
    id: String,
    label: String,
    column: bool,
    priority: Option<String>,
}

pub struct Kanban(Vec<Item>);

impl Kanban {
    pub fn parse(statements: &[Statement], limit: usize) -> Result<Self, String> {
        if statements[0].text != "kanban" {
            return Err(statements[0].error(
                "E_SYNTAX",
                &statements[0].text,
                "Unexpected Kanban header suffix",
            ));
        }
        let mut items = Vec::new();
        let mut ids = BTreeSet::new();
        let mut column = 0;
        for statement in &statements[1..] {
            if items.len() >= (limit / 1024).min(2048) {
                return Err("mmdc: E_LIMIT: Kanban item limit exceeded\n".into());
            }
            let text = statement.text.as_str();
            let end = text
                .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '.')))
                .unwrap_or(text.len());
            let id = &text[..end];
            if id.is_empty() || !ids.insert(id.to_owned()) {
                return Err(statement.error(
                    "E_SYNTAX",
                    text,
                    "Kanban item requires a unique identifier",
                ));
            }
            let mut rest = text[end..].trim();
            let mut label = id.to_owned();
            if rest.starts_with('[') {
                let mut quote = false;
                let mut escaped = false;
                let mut close = None;
                for (i, c) in rest.char_indices().skip(1) {
                    if escaped {
                        escaped = false;
                        continue;
                    }
                    if c == '\\' && quote {
                        escaped = true;
                        continue;
                    }
                    if c == '"' {
                        quote = !quote;
                    } else if c == ']' && !quote {
                        close = Some(i);
                        break;
                    }
                }
                let close = close
                    .ok_or_else(|| statement.error("E_SYNTAX", rest, "Unclosed Kanban label"))?;
                label = scanner::label(&rest[1..close], statement, rest)?;
                rest = rest[close + 1..].trim();
            }
            let mut ticket = None;
            let mut assigned = None;
            let mut priority = None;
            if rest.starts_with("@{") && rest.ends_with('}') {
                let raw: Vec<_> = rest[1..].encode_utf16().collect();
                let value = yaml::parse_with_options(
                    &raw,
                    None,
                    yaml::ParseOptions {
                        object_root: false,
                        unique_keys: true,
                        ..Default::default()
                    },
                )
                .map_err(|_| statement.error("E_SYNTAX", rest, "Invalid Kanban metadata"))?
                .value;
                let Value::Object(pairs) = value else {
                    return Err(statement.error(
                        "E_SYNTAX",
                        rest,
                        "Kanban metadata must be a mapping",
                    ));
                };
                for (key, value) in pairs {
                    let key = String::from_utf16_lossy(&key);
                    let value = match value {
                        Value::String(s) => String::from_utf16_lossy(&s),
                        Value::Number(n) => n.to_string(),
                        _ => {
                            return Err(statement.error(
                                "E_SYNTAX",
                                rest,
                                "Kanban metadata must be text",
                            ));
                        }
                    };
                    // Validate active content with the same label admission as other families.
                    let value = scanner::label(&value, statement, rest)?;
                    match key.as_str() {
                        "ticket" => ticket = Some(value),
                        "assigned" => assigned = Some(value),
                        "priority" => priority = Some(value),
                        _ => {
                            return Err(statement.error(
                                "E_UNSUPPORTED",
                                rest,
                                "Unsupported Kanban metadata",
                            ));
                        }
                    }
                }
                rest = "";
            }
            if !rest.is_empty() {
                return Err(statement.error("E_SYNTAX", rest, "Unexpected Kanban item suffix"));
            }
            let heading = column == 0 || statement.column <= column;
            if heading {
                column = statement.column;
            } else {
                for value in [ticket, assigned].into_iter().flatten() {
                    label.push('\n');
                    label.push_str(&value);
                }
            }
            items.push(Item {
                id: id.into(),
                label,
                column: heading,
                priority,
            });
        }
        if items.is_empty() {
            return Err("mmdc: E_SYNTAX: Kanban requires data\n".into());
        }
        Ok(Self(items))
    }

    pub fn layout(
        self,
        theme: &Theme<'_>,
        padding: f64,
        title: Option<&str>,
        mut limit: usize,
    ) -> Result<Scene, String> {
        let mut scene = Scene {
            width: padding * 2.,
            height: padding * 2.,
            elements: Vec::new(),
            paint: Vec::new(),
        };
        let mut x = padding;
        let mut index = 0;
        while index < self.0.len() {
            let end = self.0[index + 1..]
                .iter()
                .position(|n| n.column)
                .map_or(self.0.len(), |n| index + 1 + n);
            let mut measured = Vec::new();
            let mut height = 12.;
            for item in &self.0[index..end] {
                let (lines, _) =
                    text_block(&item.label, 14., item.column, 200., (limit / 64).min(4096))
                        .ok_or("mmdc: E_LIMIT: Kanban label limit exceeded\n")?;
                height += lines.len() as f64 * 20. + 36.;
                measured.push(lines);
            }
            draw_box(
                &mut scene,
                [x, padding, 248., height],
                theme.color("groupSurface"),
                theme.color("groupBorder"),
                1.,
            );
            let mut y = padding;
            for (item, lines) in self.0[index..end].iter().zip(measured) {
                let h = lines.len() as f64 * 20. + 24.;
                if !item.column {
                    let color = match item.priority.as_deref() {
                        Some("Very High") => Some(("#ef4444", [239, 68, 68, 255])),
                        Some("High") => Some(("#f97316", [249, 115, 22, 255])),
                        Some("Low") => Some(("#3b82f6", [59, 130, 246, 255])),
                        Some("Very Low") => Some(("#93c5fd", [147, 197, 253, 255])),
                        _ => None,
                    };
                    draw_box(
                        &mut scene,
                        [x + 12., y, 224., h],
                        theme.color("surface"),
                        color.unwrap_or_else(|| theme.color("border")),
                        if color.is_some() { 3. } else { 1. },
                    );
                }
                let (color, rgba) = theme.color("text");
                let weight = if item.column { 700 } else { 400 };
                for (i, line) in lines.into_iter().enumerate() {
                    let start = x + 24.;
                    let baseline = y + 26. + i as f64 * 20.;
                    let element = format!(
                        r#"<text data-id="{}" x="{start}" y="{baseline}" font-family="{}" font-size="14" font-weight="{weight}" fill="{}">{}</text>"#,
                        esc(&item.id),
                        esc(&theme.font),
                        esc(color),
                        esc(&line)
                    );
                    limit = limit
                        .checked_sub(element.len() + 128)
                        .ok_or("mmdc: E_LIMIT: Kanban output byte limit exceeded\n")?;
                    scene.elements.push(element);
                    scene.paint.push(Paint::Text {
                        mono: false,
                        italic: false,
                        start,
                        baseline,
                        size: 14.,
                        weight,
                        color: rgba,
                        text: line,
                    });
                }
                limit = limit
                    .checked_sub(512)
                    .ok_or("mmdc: E_LIMIT: Kanban output byte limit exceeded\n")?;
                y += h + 12.;
            }
            scene.height = scene.height.max(padding * 2. + height);
            scene.width = x + 248. + padding;
            x += 272.;
            index = end;
        }
        if let Some(title) = title {
            scene.add_title(title, padding, theme);
        }
        Ok(scene)
    }
}

fn draw_box(
    scene: &mut Scene,
    bounds: [f64; 4],
    fill: (&str, [u8; 4]),
    stroke: (&str, [u8; 4]),
    thickness: f64,
) {
    let [x, y, width, height] = bounds;
    scene.elements.push(format!(r#"<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="6" fill="{}" stroke="{}" stroke-width="{thickness}"/>"#, esc(fill.0), esc(stroke.0)));
    scene.paint.push(Paint::Box {
        bounds,
        shape: Shape::Rounded,
        shadow: None,
        style: BoxStyle {
            dash: None,
            dashed: false,
            radius: 6.,
            fill: fill.1,
            header: None,
            border: stroke.1,
            thickness,
        },
    });
}
