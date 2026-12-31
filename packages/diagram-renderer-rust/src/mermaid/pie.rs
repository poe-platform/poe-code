use super::raster::{BoxStyle, Paint};
use super::{Scene, esc, measure};
use terminal_png_rust::color::parse_color;
use std::fmt::Write;

pub struct Pie {
    pub title: Option<String>,
    show_data: bool,
    slices: Vec<(String, f64)>,
    total: f64,
}

impl Pie {
    pub fn parse(
        stmts: &[super::Statement],
        limit: usize,
    ) -> Result<Self, String> {
        let mut header = stmts[0].text[3..].trim();
        let show_data = header.starts_with("showData");
        if show_data {
            header = header[8..].trim();
        }
        let title = |s: &str| -> Result<String, String> {
            let s = s.trim();
            if let Some(msg) = super::scanner::unsafe_label(s) {
                return Err(format!("mmdc: E_UNSUPPORTED: {msg}\n"));
            }
            Ok(s.into())
        };
        let mut pie = Self {
            title: None,
            show_data,
            slices: Vec::new(),
            total: 0.,
        };
        if let Some(raw) = header.strip_prefix("title ") {
            pie.title = Some(title(raw)?);
        } else if !header.is_empty() {
            return Err("mmdc: E_SYNTAX: Invalid pie header\n".into());
        }
        for stmt in &stmts[1..] {
            let text = stmt.text.trim_end();
            if let Some(raw) = text.strip_prefix("title ") {
                pie.title = Some(title(raw)?);
                continue;
            }
            let fail = |msg: &str| stmt.error("E_SYNTAX", text, msg);
            let bytes = text.as_bytes();
            let quote = bytes[0];
            if !matches!(quote, b'\'' | b'"') {
                return Err(fail("Pie labels must be quoted"));
            }
            let end = (1..bytes.len())
                .find(|&i| bytes[i] == quote && bytes[i - 1] != b'\\')
                .ok_or_else(|| fail("Invalid pie slice"))?;
            let raw = text[end + 1..]
                .trim()
                .strip_prefix(':')
                .ok_or_else(|| fail("Invalid pie slice"))?
                .trim();
            let value = super::number(raw);
            if raw.is_empty() || !value.is_finite() || value < 0. {
                return Err(fail("Pie values must be finite nonnegative numbers"));
            }
            pie.total += value;
            if !pie.total.is_finite() {
                return Err("mmdc: E_SYNTAX: Pie total exceeds numeric range\n".into());
            }
            let label = super::scanner::label(&text[..=end], stmt, text)?;
            if pie.slices.len() >= limit / 256 {
                return Err("mmdc: E_LIMIT: Node limit exceeded\n".into());
            }
            pie.slices.push((label, value));
        }
        if pie.total == 0. {
            return Err("mmdc: E_SYNTAX: Pie requires a positive total\n".into());
        }
        Ok(pie)
    }

    pub fn layout(
        &self,
        theme: &super::config::Theme,
        padding: f64,
        mut limit: usize,
    ) -> Result<Scene, String> {
        super::config::charge_attributes(
            &mut limit,
            &[(
                &theme.font,
                self.slices.len() + usize::from(self.title.is_some()),
            )],
        )?;
        let font = &theme.font;
        let mut labels = Vec::new();
        let mut legend: f64 = 120.;
        for (label, v) in &self.slices {
            let data = if self.show_data {
                format!(" [{}]", super::nonnegative_number(*v))
            } else {
                String::new()
            };
            let pct = 100. * (v / self.total);
            // Exact halfway cases for one decimal place have a fractional part
            // of .25 or .75. ECMAScript toFixed rounds these upwards.
            let percent = if matches!(pct.fract(), 0.25 | 0.75) {
                let tenths = (pct * 10.).round() as u32;
                format!("{}.{}", tenths / 10, tenths % 10)
            } else {
                format!("{pct:.1}")
            };
            let label = format!("{label}{data} ({percent}%)");
            legend = legend.max(measure(&label, 13., false));
            labels.push(label);
        }
        legend += 24.;
        let title = self.title.as_deref().filter(|s| !s.is_empty());
        let title_h = if title.is_some() { 40. } else { 0. };
        let cx = padding + 120.;
        let cy = padding + title_h + 120.;
        let legend_x = padding + 280.;
        let text_x = padding + 292.;
        let title_width = title.map_or(0., |t| measure(t, 16., true));
        let width = (padding * 2. + 280. + legend).max(title_width + padding * 2.);
        let height = padding * 2. + title_h + 240.max(self.slices.len() * 48) as f64;
        let mut elements = Vec::new();
        let mut nodes = Vec::new();
        let mut paint = Vec::new();
        let mut ends = Vec::new();
        let mut angle = -std::f64::consts::FRAC_PI_2;
        let colors = [
            ("#4e79a7", "#fff"),
            ("#f28e2b", "#0f172a"),
            ("#e15759", "#fff"),
            ("#76b7b2", "#0f172a"),
            ("#59a14f", "#fff"),
            ("#edc948", "#0f172a"),
            ("#b07aa1", "#0f172a"),
            ("#ff9da7", "#0f172a"),
        ];
        for (i, ((_, v), label)) in self.slices.iter().zip(labels).enumerate() {
            let (fill, color) = colors[i % colors.len()];
            let sweep = std::f64::consts::TAU * (v / self.total);
            let (sin, cos) = angle.sin_cos();
            let (x, y) = (cx + 120. * cos, cy + 120. * sin);
            let mut path = format!("M {cx} {cy} L {x} {y}");
            if sweep == std::f64::consts::TAU {
                // Coincident endpoints need two arcs to describe a full circle.
                write!(path, " A 120 120 0 0 1 {} {} A 120 120 0 0 1 {x} {y}",
                    cx - 120. * cos, cy - 120. * sin).unwrap();
            } else if sweep > 0. {
                let (sin, cos) = (angle + sweep).sin_cos();
                let large = u8::from(sweep > std::f64::consts::PI);
                write!(path, " A 120 120 0 {large} 1 {} {}",
                    cx + 120. * cos, cy + 120. * sin).unwrap();
            }
            path.push_str(" Z");
            angle += sweep;
            ends.push((angle, parse_color(fill).unwrap()));
            elements.push(format!(
                r#"<path class="mmdc-pie-slice" d="{path}" fill="{fill}" />"#
            ));
            let y = padding + title_h + (i * 48) as f64;
            paint.push(Paint::Box {
                bounds: [legend_x, y, legend, 24.],
                shape: super::Shape::Rect,
                shadow: None,
                style: BoxStyle {
                    dash: None,
                    dashed: false,
                    header: None,
                    radius: 3.,
                    fill: parse_color(fill).unwrap(),
                    border: parse_color(fill).unwrap(),
                    thickness: 0.,
                },
            });
            paint.push(Paint::Text {
                mono: false,
                italic: false,
                start: text_x,
                baseline: y + 17.,
                size: 13.,
                weight: 400,
                color: parse_color(color).unwrap(),
                text: label.clone(),
            });
            let text_width = super::measure(&label, 13., false);
            nodes.push(format!(r#"<g class="mmdc-node" data-id="legend_{i}"><rect x="{legend_x}" y="{y}" width="{legend}" height="24" rx="3" fill="{fill}" stroke="{fill}" stroke-width="0"/><text xml:space="preserve" x="{text_x}" y="{}" fill="{color}" font-family="{font}" font-size="13" font-weight="400" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="start">{}</text></g>"# ,y+17.,esc(&label)));
        }
        elements.extend(nodes);
        paint.insert(0, Paint::Pie { cx, cy, ends });
        if let Some(t) = title {
            let (color, text_rgba) = theme.color("text");
            paint.push(Paint::Text {
                mono: false,
                italic: false,
                start: (width - title_width) / 2.,
                baseline: padding + 13.,
                size: 16.,
                weight: 600,
                color: text_rgba,
                text: t.into(),
            });
            let text_width = title_width;
            elements.push(format!(r#"<g class="mmdc-node" data-id="pie_title"><rect x="{padding}" y="{padding}" width="{}" height="16" rx="0" fill="transparent" stroke="transparent" stroke-width="0"/><text xml:space="preserve" x="{}" y="{}" fill="{color}" font-family="{font}" font-size="16" font-weight="700" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="middle">{}</text></g>"#,width-2.*padding,width/2.,padding+13.,esc(t)));
        }
        Ok(Scene {
            width,
            height,
            elements,
            paint,
        })
    }
}
