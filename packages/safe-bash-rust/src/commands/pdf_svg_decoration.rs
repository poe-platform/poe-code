//! Text decorations use their declaring span's paint and font metrics. Child
//! spans keep the ancestor's decoration even when they specify `none`.
use super::*;

pub(super) fn paint(
    spans: &[Span],
    glyphs: &[Glyph],
    strike_pass: bool,
    ops: &mut Vec<String>,
    work: &mut usize,
) -> Result<(), String> {
    for span in spans {
        let Some(lines) = span.attrs.get("text-decoration-line") else {
            continue;
        };
        let lines: Vec<_> = lines.split_whitespace().filter(|s| *s != "none").collect();
        if lines
            .iter()
            .any(|s| !matches!(*s, "underline" | "overline" | "line-through"))
        {
            return Err("Unsupported SVG text decoration line".into());
        }
        let lines: Vec<_> = lines
            .into_iter()
            .filter(|s| (*s == "line-through") == strike_pass)
            .collect();
        if lines.is_empty() {
            continue;
        }
        let style = span
            .attrs
            .get("text-decoration-style")
            .map_or("solid", String::as_str);
        if !matches!(style, "solid" | "double") {
            return Err("Unsupported SVG text decoration style".into());
        }
        let fill = span
            .attrs
            .get("text-decoration-color")
            .or_else(|| span.attrs.get("fill"))
            .map_or("black", String::as_str);
        let fill = if fill.eq_ignore_ascii_case("currentColor") {
            span.attrs.get("color").map_or("black", String::as_str)
        } else {
            fill
        };
        if fill == "none" {
            continue;
        }
        if parse_color(fill)?[3] != 255 {
            return Err("Unsupported SVG text decoration opacity".into());
        }
        if span
            .attrs
            .get("stroke")
            .is_some_and(|v| !v.is_empty() && v != "none")
        {
            return Err("Unsupported SVG text decoration stroke".into());
        }
        let size = length(span.attrs.get("font-size"), 16., 16.)?;
        if size == 0. {
            continue;
        }
        let font = preferred_font(&span.attrs)?;
        let font = face(font);
        let em = f64::from(font.units_per_em());
        let scale = size / em;
        let (underline, thickness) = font
            .underline_metrics()
            .map_or((-em / 9., em / 12.), |(y, t)| {
                (f64::from(y), if t > 0 { f64::from(t) } else { em / 12. })
            });
        let thickness = thickness * scale;
        let strike = font
            .strikeout_metrics()
            .map_or(em * 0.3, |(y, _)| f64::from(y));
        let mut segments = Vec::<[f64; 3]>::new();
        let mut segment: Option<[f64; 3]> = None;
        for glyph in &glyphs[span.range.start.min(glyphs.len())..span.range.end.min(glyphs.len())] {
            *work = work.checked_sub(64).ok_or("SVG decorations exceed limit")?;
            if glyph.size == 0.
                || spans[glyph.span]
                    .attrs
                    .get("visibility")
                    .is_some_and(|v| matches!(v.as_str(), "hidden" | "collapse"))
            {
                if let Some(s) = segment.take() {
                    segments.push(s);
                }
                continue;
            }
            if let Some(s) = &mut segment {
                if (s[1] - glyph.x).abs() < 1e-8 && s[2] == glyph.y {
                    s[1] = glyph.x + glyph.advance;
                    continue;
                }
                segments.push(*s);
            }
            segment = Some([glyph.x, glyph.x + glyph.advance, glyph.y]);
        }
        if let Some(s) = segment {
            segments.push(s);
        }
        ops.extend(["q".into(), color(fill, "rg")?]);
        for line in lines {
            let offset = -scale
                * match line {
                    "underline" => underline,
                    "overline" => f64::from(font.ascent()),
                    _ => strike,
                };
            for &[x, end, y] in &segments {
                if x == end {
                    continue;
                }
                for copy in 0..if style == "double" { 2 } else { 1 } {
                    *work = work
                        .checked_sub(128)
                        .ok_or("SVG decorations exceed limit")?;
                    let rect = [
                        x.min(end),
                        y + offset - thickness / 2. + f64::from(copy) * 2. * thickness,
                        (end - x).abs(),
                        thickness,
                    ];
                    if !rect.iter().all(|v| v.is_finite()) {
                        return Err("SVG decoration exceeds numeric range".into());
                    }
                    ops.extend([op(&rect, "re"), "f".into()]);
                }
            }
        }
        ops.push("Q".into());
    }
    Ok(())
}
