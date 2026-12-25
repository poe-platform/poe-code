use super::{
    Scene, Shape, config, esc, measure,
    raster::{BoxStyle, Paint},
    scanner::{self, Statement},
};

struct Item {
    label: String,
    value: f64,
    parent: usize,
}

#[derive(Default)]
pub struct Treemap {
    pub title: Option<String>,
    items: Vec<Item>,
}

impl Treemap {
    pub fn parse(
        stmts: &[Statement],
        limit: usize,
        check: &mut impl FnMut() -> Result<(), String>,
    ) -> Result<Self, String> {
        check()?;
        if !matches!(stmts[0].text.as_str(), "treemap" | "treemap-beta") {
            return Err(stmts[0].error("E_SYNTAX", &stmts[0].text, "Invalid treemap header"));
        }
        let mut chart = Self::default();
        let mut parents: Vec<(usize, usize)> = Vec::new();
        let mut description = None;
        for stmt in &stmts[1..] {
            check()?;
            if stmt.read_metadata(&mut chart.title, &mut description)? {
                continue;
            }
            if chart.items.len() >= (limit / 256).min(4096) {
                return Err("mmdc: E_LIMIT: Treemap item limit exceeded\n".into());
            }
            let text = stmt.text.as_str();
            if !text.starts_with('"') {
                return Err(stmt.error("E_SYNTAX", text, "Treemap names must be quoted"));
            }
            let mut chars = text.char_indices().skip(1);
            let mut end = None;
            while let Some((i, c)) = chars.next() {
                if c == '\\' {
                    chars.next();
                } else if c == '"' {
                    end = Some(i);
                    break;
                }
            }
            let end = end.ok_or_else(|| stmt.error("E_SYNTAX", text, "Unclosed treemap name"))?;
            let label = scanner::label(&text[..=end], stmt, text)?;
            let rest = text[end + 1..].trim();
            let mut value = 0.;
            if !rest.is_empty() {
                value = rest
                    .strip_prefix([':', ','])
                    .and_then(|raw| {
                        let raw = raw.trim();
                        if raw.is_empty() || !raw.chars().all(|c| c.is_ascii_digit() || c == '.') {
                            return None;
                        }
                        raw.parse::<f64>().ok().filter(|n| n.is_finite())
                    })
                    .ok_or_else(|| {
                        stmt.error(
                            "E_SYNTAX",
                            text,
                            "Treemap values must be nonnegative finite decimals",
                        )
                    })?;
            }
            while parents
                .last()
                .is_some_and(|&(column, _)| column >= stmt.column)
            {
                parents.pop();
            }
            if parents.len() >= 64 {
                return Err("mmdc: E_LIMIT: Treemap nesting limit exceeded\n".into());
            }
            let parent = parents.last().map_or(usize::MAX, |&(_, i)| i);
            let index = chart.items.len();
            chart.items.push(Item {
                label,
                value,
                parent,
            });
            // Indented leaves stay siblings; only sections become parents.
            if rest.is_empty() {
                parents.push((stmt.column, index));
            }
        }
        Ok(chart)
    }

    pub fn layout(
        &self,
        theme: &config::Theme,
        padding: f64,
        mut limit: usize,
        check: &mut impl FnMut() -> Result<(), String>,
    ) -> Result<Scene, String> {
        check()?;
        let count = self.items.len();
        limit = limit
            .checked_sub((count + 1) * 512)
            .ok_or("mmdc: E_LIMIT: Treemap render budget exceeded\n")?;
        config::charge_attributes(&mut limit, &[(&theme.font, count * 2 + 1)])?;
        let mut totals: Vec<_> = self.items.iter().map(|item| item.value).collect();
        totals.push(0.);
        let mut children = vec![Vec::new(); count + 1];
        for i in (0..count).rev() {
            check()?;
            let parent = self.items[i].parent.min(count);
            children[parent].push(i);
            totals[parent] += totals[i];
            if !totals[parent].is_finite() {
                return Err("mmdc: E_SYNTAX: Treemap total exceeds numeric range\n".into());
            }
        }
        let mut scene = Scene {
            width: 640. + 2. * padding,
            height: 400. + 2. * padding,
            elements: Vec::new(),
            paint: Vec::new(),
        };
        let mut bounds = vec![None; count];
        let mut pending = vec![(count, [padding, padding, 640., 400.])];
        while let Some((index, [x, y, width, height])) = pending.pop() {
            check()?;
            let horizontal = width >= height;
            let mut offset = 0.;
            for &child in children[index].iter().rev() {
                check()?;
                if totals[child] == 0. || totals[index] == 0. {
                    continue;
                }
                let size =
                    (if horizontal { width } else { height }) * (totals[child] / totals[index]);
                let rect = if horizontal {
                    [x + offset, y, size, height]
                } else {
                    [x, y + offset, width, size]
                };
                bounds[child] = Some(rect);
                offset += size;
                if !children[child].is_empty() {
                    let [x, y, width, height] = rect;
                    let inset = 4_f64.min(width / 4.).min(height / 4.);
                    let header = 28_f64.min(height / 3.);
                    pending.push((
                        child,
                        [
                            x + inset,
                            y + header,
                            width - 2. * inset,
                            height - header - inset,
                        ],
                    ));
                }
            }
        }
        for (i, bounds) in bounds.into_iter().enumerate() {
            check()?;
            let Some([x, y, width, height]) = bounds else {
                continue;
            };
            let branch = !children[i].is_empty();
            let (fill, rgba) = theme.color(if branch {
                "groupSurface"
            } else {
                "accentSurface"
            });
            let (stroke, border) = theme.color("borderStrong");
            scene.elements.push(format!(r#"<rect class="mmdc-treemap-node" x="{x}" y="{y}" width="{width}" height="{height}" fill="{fill}" stroke="{stroke}"/>"#));
            scene.paint.push(Paint::Box {
                bounds: [x, y, width, height],
                shape: Shape::Rect,
                shadow: None,
                style: BoxStyle {
                    dash: None,
                    dashed: false,
                    header: None,
                    radius: 0.,
                    fill: rgba,
                    border,
                    thickness: 1.,
                },
            });
            let label = &self.items[i].label;
            let value = totals[i].to_string();
            let text_width = if branch {
                measure(label, 1., false) + measure(&value, 1., false) + 1.
            } else {
                measure(label, 1., false).max(measure(&value, 1., false))
            };
            let size = 14_f64
                .min((height - 12.).max(0.) / if branch { 3. } else { 4. })
                .min((width - 8.).max(0.) / text_width.max(1.));
            for (value, x, y, right) in [
                (label.as_str(), x + 4., y + size + 2., false),
                (
                    value.as_str(),
                    if branch { x + width - 4. } else { x + 4. },
                    y + if branch { size } else { 2. * size } + 2.,
                    branch,
                ),
            ] {
                let start = x - if right {
                    measure(value, size, false)
                } else {
                    0.
                };
                let (color, rgba) = theme.color("text");
                scene.elements.push(format!(r#"<text x="{start}" y="{y}" fill="{color}" font-family="{}" font-size="{size}">{}</text>"#, theme.font, esc(value)));
                scene.paint.push(Paint::Text {
                    mono: false,
                    italic: false,
                    start,
                    baseline: y,
                    size,
                    weight: 400,
                    color: rgba,
                    text: value.into(),
                });
            }
        }
        if let Some(title) = &self.title {
            let width = measure(title, 16., true);
            scene.width = scene.width.max(width + 2. * padding);
            let start = (scene.width - width) / 2.;
            let baseline = scene.height + 18.;
            let (color, rgba) = theme.color("text");
            scene.elements.push(format!(r#"<text x="{start}" y="{baseline}" fill="{color}" font-family="{}" font-size="16" font-weight="600">{}</text>"#, theme.font, esc(title)));
            scene.paint.push(Paint::Text {
                mono: false,
                italic: false,
                start,
                baseline,
                size: 16.,
                weight: 600,
                color: rgba,
                text: title.clone(),
            });
            scene.height += 24. + padding;
        }
        Ok(scene)
    }
}
