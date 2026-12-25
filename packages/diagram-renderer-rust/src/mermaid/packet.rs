use super::{
    Scene, Shape, Statement,
    config::Theme,
    esc, measure,
    raster::{BoxStyle, Paint},
};
use std::fmt::Write;

struct Field {
    start: usize,
    end: usize,
    label: String,
}

pub struct Packet {
    fields: Vec<Field>,
}

impl Packet {
    pub fn parse(
        statements: &[Statement],
        title: &mut Option<String>,
        description: &mut Option<String>,
        limit: usize,
        check: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<Self, String> {
        let first = &statements[0];
        if !matches!(first.text.as_str(), "packet" | "packet-beta") {
            return Err(first.error("E_SYNTAX", &first.text, "Invalid packet header"));
        }
        let mut fields = Vec::new();
        let mut next: u64 = 0;
        let mut remaining = limit;
        for (i, statement) in statements.iter().enumerate().skip(1) {
            check()?;
            let text = statement.text.as_str();
            let fail = |message| statement.error("E_SYNTAX", text, message);
            if statement.line == statements[i - 1].line {
                return Err(fail("Packet statements require separate lines"));
            }
            if statement.read_metadata(title, description)? {
                continue;
            }
            let (range, raw) = text
                .split_once(':')
                .ok_or_else(|| fail("Packet fields require a bit range and quoted label"))?;
            let (range, raw) = (range.trim(), raw.trim());
            let quote = raw.as_bytes().first().copied().unwrap_or(0);
            if !matches!(quote, b'\'' | b'"')
                || raw.len() < 2
                || raw.as_bytes().last() != Some(&quote)
            {
                return Err(fail("Packet labels must be quoted"));
            }
            let mut chars = raw[1..raw.len() - 1].chars();
            while let Some(ch) = chars.next() {
                if ch == '\\' {
                    chars.next();
                } else if ch as u32 == u32::from(quote) {
                    return Err(fail("Unexpected text after packet label"));
                }
            }
            let integer = |raw: &str| -> Result<u64, String> {
                let digits = raw.trim();
                if digits.is_empty()
                    || (digits.len() > 1 && digits.starts_with('0'))
                    || !digits.bytes().all(|c| c.is_ascii_digit())
                {
                    return Err(fail("Invalid packet bit number"));
                }
                digits
                    .parse::<u64>()
                    .ok()
                    .filter(|&n| n <= 9_007_199_254_740_991)
                    .ok_or_else(|| fail("Packet bit number exceeds numeric range"))
            };
            let (start, end) = if let Some(bits) = range.strip_prefix('+') {
                let bits = integer(bits)?;
                let end = next
                    .checked_add(bits)
                    .and_then(|n| n.checked_sub(1))
                    .ok_or_else(|| fail("Invalid packet range"))?;
                (next, end)
            } else if let Some((start, end)) = range.split_once('-') {
                (integer(start)?, integer(end)?)
            } else {
                let start = integer(range)?;
                (start, start)
            };
            if end > 9_007_199_254_740_991 || end < start || start != next {
                return Err(fail(
                    "Packet fields must be positive, contiguous ranges starting at bit 0",
                ));
            }
            if end >= 320000 {
                return Err("mmdc: E_LIMIT: Packet exceeds 10000 rows\n".into());
            }
            // Bound row expansion and repeated labels before allocating any pieces.
            let pieces = (end / 32 - start / 32 + 1) as usize;
            let cost = pieces.checked_mul(1024usize.saturating_add(raw.len().saturating_mul(12)));
            remaining = cost
                .and_then(|cost| remaining.checked_sub(cost))
                .ok_or("mmdc: E_LIMIT: Packet row expansion exceeds limit\n")?;
            let label = super::scanner::label(raw, statement, raw)?;
            fields.push(Field {
                start: start as usize,
                end: end as usize,
                label,
            });
            next = end + 1;
        }
        Ok(Self { fields })
    }

    pub fn layout(
        &self,
        theme: &Theme,
        padding: f64,
        title: Option<&str>,
        mut limit: usize,
        check: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<Scene, String> {
        let (fill, fill_rgba) = theme.color("surface");
        let (stroke, stroke_rgba) = theme.color("border");
        let (color, text_rgba) = theme.color("text");
        let font = &theme.font;
        let mut scene = Scene {
            width: padding * 2. + 1024.,
            height: padding * 2. + 72.,
            elements: Vec::new(),
            paint: Vec::new(),
        };
        for (index, field) in self.fields.iter().enumerate() {
            let mut start = field.start;
            while start <= field.end {
                check()?;
                super::config::charge_attributes(
                    &mut limit,
                    &[
                        (font, 3),
                        (fill, 1),
                        (stroke, 1),
                        (color, 3),
                        (&field.label, 2),
                    ],
                )?;
                let row = start / 32;
                let end = field.end.min(row * 32 + 31);
                let x = padding + (start % 32 * 32) as f64;
                let y = padding + 20. + (row * 72) as f64;
                let width = ((end - start + 1) * 32) as f64;
                let mut element = format!(
                    r#"<g class="mmdc-node" data-id="packet_{index}_{row}"><rect x="{x}" y="{y}" width="{width}" height="48" fill="{fill}" stroke="{stroke}" stroke-width="1"/>"#
                );
                scene.paint.push(Paint::Box {
                    bounds: [x, y, width, 48.],
                    shape: Shape::Rect,
                    shadow: None,
                    style: BoxStyle {
                        dash: None,
                        dashed: false,
                        radius: 0.,
                        header: None,
                        fill: fill_rgba,
                        border: stroke_rgba,
                        thickness: 1.,
                    },
                });
                let mut text = |value: &str, x: f64, y: f64, size: f64, anchor: &str| {
                    let text_width = measure(value, size, false);
                    write!(element, r#"<text xml:space="preserve" x="{x}" y="{y}" fill="{color}" font-family="{font}" font-size="{size}" font-weight="400" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="{anchor}">{}</text>"#, esc(value)).unwrap();
                    let start = x - if anchor == "middle" {
                        text_width / 2.
                    } else if anchor == "end" {
                        text_width
                    } else {
                        0.
                    };
                    scene.paint.push(Paint::Text {
                        mono: false,
                        italic: false,
                        start,
                        baseline: y,
                        size,
                        weight: 400,
                        color: text_rgba,
                        text: value.into(),
                    });
                };
                let size =
                    14.0_f64.min(14. * (width - 8.) / measure(&field.label, 14., false).max(1.));
                text(
                    &field.label,
                    x + width / 2.,
                    y + 24. + size * 0.35,
                    size,
                    "middle",
                );
                text(
                    &start.to_string(),
                    x + if start == end { width / 2. } else { 4. },
                    y - 5.,
                    10.,
                    if start == end { "middle" } else { "start" },
                );
                if start != end {
                    text(&end.to_string(), x + width - 4., y - 5., 10., "end");
                }
                element.push_str("</g>");
                scene.elements.push(element);
                scene.height = padding * 2. + ((row + 1) * 72) as f64;
                start = end + 1;
            }
        }
        if let Some(title) = title {
            super::config::charge_attributes(&mut limit, &[(font, 1), (color, 1), (title, 2)])?;
            scene.add_title(title, padding, theme);
        }
        Ok(scene)
    }
}
