//! DrawingML text layout shared by worksheet views and SVG previews.
use super::*;
use std::sync::OnceLock;
use terminal_png_rust::font::Font;

#[derive(Clone)]
struct Style {
    size: f64,
    family: String,
    bold: bool,
    italic: bool,
    underline: &'static str,
    strike: u8,
    paint: String,
    opacity: f64,
}

pub(in crate::commands::spreadsheet) fn fallback(family: &str) -> &'static str {
    let name = family.to_ascii_lowercase();
    if name.contains("serif") && !name.contains("sans")
        || name.contains("times")
        || matches!(
            name.as_str(),
            "cambria" | "georgia" | "garamond" | "palatino linotype" | "book antiqua"
        )
    {
        "Times New Roman,serif"
    } else if name.contains("mono") || name.contains("courier") {
        "Courier New,monospace"
    } else {
        "Arial,sans-serif"
    }
}
pub(in crate::commands::spreadsheet) fn font(family: &str, bold: bool, italic: bool) -> &'static Font<'static> {
    static FONTS: [OnceLock<Font<'static>>; pdf_ast_rust::FONT_DATA.len()] = [const { OnceLock::new() }; pdf_ast_rust::FONT_DATA.len()];
    let index = pdf_ast_rust::builtin_font(fallback(family), bold, italic)
        .expect("supported drawing fallback font");
    FONTS[index]
        .get_or_init(|| Font::new(pdf_ast_rust::FONT_DATA[index]).expect("bundled document font"))
}

// The same major/minor aliases are used by shape defaults and explicit text runs.
// Apache POI XSLFTextRun resolves these against the selected theme collection.
pub(in crate::commands::spreadsheet) fn family<'a>(name: &'a str, fonts: Option<&'a Element>) -> Option<&'a str> {
    let (collection, group) = match name {
        "+mj-lt" => ("majorFont", "latin"),
        "+mn-lt" => ("minorFont", "latin"),
        "+mj-ea" => ("majorFont", "ea"),
        "+mn-ea" => ("minorFont", "ea"),
        "+mj-cs" => ("majorFont", "cs"),
        "+mn-cs" => ("minorFont", "cs"),
        _ if name.starts_with('+') => return None,
        _ => return (!name.trim().is_empty()).then_some(name),
    };
    fonts
        .and_then(|e| child(e, MAIN, collection))
        .and_then(|e| child(e, MAIN, group))
        .and_then(|e| attr(e, "typeface"))
        .filter(|name| !name.trim().is_empty())
}

pub(in crate::commands::spreadsheet) fn width(text: &str, size: f64, selected: &Font<'_>) -> f64 {
    advances(text, size, selected).map(|(_, width)| width).sum()
}

// Put pair kerning on the preceding glyph so cumulative advances also locate
// word starts correctly (for example Arial's space/A pair).
pub(in crate::commands::spreadsheet) fn advances<'a>(
    text: &'a str, size: f64, selected: &'a Font<'_>,
) -> impl Iterator<Item = (char, f64)> + 'a {
    static FALLBACK: OnceLock<Font<'static>> = OnceLock::new();
    let mut glyphs = text.chars().map(move |c| {
        let glyph = selected.glyph_index(c as u32);
        let face = if glyph == 0 {
            FALLBACK.get_or_init(|| Font::new(pdf_ast_rust::FONT_DATA[11]).expect("bundled CJK font"))
        } else { selected };
        (c, face, if glyph == 0 { face.glyph_index(c as u32) } else { glyph })
    }).peekable();
    std::iter::from_fn(move || {
        let (c, face, glyph) = glyphs.next()?;
        let adjustment = match glyphs.peek() {
            Some((_, next_face, next)) if std::ptr::eq(*next_face, face) => face.kerning(glyph, *next).unwrap_or(0),
            _ => 0,
        };
        Some((c, f64::from(i32::from(face.advance(glyph).unwrap_or(0)) + adjustment) * size
            / f64::from(face.units_per_em())))
    })
}

pub(in crate::commands::spreadsheet) fn underline(value: &str) -> &'static str {
    ["none", "words", "sng", "dbl", "heavy", "dotted", "dottedHeavy",
            "dash", "dashHeavy", "dashLong", "dashLongHeavy", "dotDash", "dotDashHeavy",
            "dotDotDash", "dotDotDashHeavy", "wavy", "wavyHeavy", "wavyDbl"]
            .into_iter().find(|known| *known == value).unwrap_or("sng")
}

fn styled(
    base: &Style,
    node: Option<&Element>,
    theme: &[Node],
    fonts: Option<&Element>,
    reference: Option<&Element>,
    work: &mut usize,
) -> Result<Style, String> {
    pay(
        work,
        base.family
            .len()
            .saturating_add(base.paint.len())
            .saturating_add(128),
    )?;
    let mut style = base.clone();
    let Some(node) = node else { return Ok(style) };
    style.size = number(node, "sz", style.size * 75.)? / 75.;
    if !(0.1..=2000.).contains(&style.size) {
        return Err("Invalid drawing text size".into());
    }
    for (key, target) in [("b", &mut style.bold), ("i", &mut style.italic)] {
        if attr(node, key).is_some() {
            *target = flag(Some(node), key);
        }
    }
    if let Some(value) = attr(node, "u") {
        style.underline = underline(value);
    }
    if let Some(value) = attr(node, "strike") {
        style.strike = match value { "noStrike" => 0, "dblStrike" => 2, _ => 1 };
    }
    if let Some(family) = child(node, MAIN, "latin")
        .and_then(|n| attr(n, "typeface"))
        .and_then(|name| family(name, fonts))
    {
        pay(work, family.len())?;
        style.family = family.to_owned();
    }
    if child(node, MAIN, "noFill").is_some() {
        style.paint = "none".into();
    } else if let Some(fill) = child(node, MAIN, "solidFill") {
        (style.paint, style.opacity) = color(fill, theme, reference)?;
    }
    Ok(style)
}

struct Glyph {
    text: String,
    style: usize,
    width: f64,
    break_after: bool,
}
// Dash proportions follow LibreOffice vcl/source/outdev/textline.cxx at
// d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a (MPL-2.0; LICENSE.LibreOffice).
// SVG paths keep underline and strike styles independent, including in exports.
pub(in crate::commands::spreadsheet) struct Decoration<'a> {
    pub underline: &'a str,
    pub strike: u8,
    pub size: f64,
    pub font: &'a Font<'a>,
    pub paint: &'a str,
    pub opacity: f64,
}

impl Decoration<'_> {
    pub(in crate::commands::spreadsheet) fn draw(
        &self,
        glyphs: impl IntoIterator<Item = (bool, f64)>,
        [x, baseline, width]: [f64; 3],
        svg: &mut String,
        work: &mut usize,
    ) -> Result<(), String> {
        if width <= 0. || self.paint == "none" {
            return Ok(());
        }
        let face = self.font;
        let mut glyphs = glyphs.into_iter();
        let scale = self.size / f64::from(face.units_per_em());
        for strike in [false, true] {
            let kind = if strike {
                if self.strike != 2 {
                    continue;
                }
                "dbl"
            } else {
                if matches!(self.underline, "none" | "sng") {
                    continue;
                }
                self.underline
            };
            pay(work, 1024)?;
            let metrics = if strike {
                face.strikeout_metrics()
            } else {
                face.underline_metrics()
            };
            let (position, thin) = metrics
                .map(|(position, thickness)| {
                    (
                        f64::from(position) * scale,
                        (f64::from(thickness) * scale).abs(),
                    )
                })
                .unwrap_or((
                    self.size * if strike { 0.3 } else { -0.1 },
                    self.size / 16.,
                ));
            let thin = thin.max(self.size / 64.);
            let heavy = kind == "heavy" || kind.ends_with("Heavy");
            let thickness = thin * if heavy { 2. } else { 1. };
            let y = baseline - position;
            let mut path = String::new();
            let mut dash = String::new();
            if kind == "words" {
                let mut offset = x;
                let mut start = None;
                for (space, advance) in glyphs.by_ref() {
                    pay(work, 64)?;
                    if space {
                        if let Some(start) = start.take() {
                            write!(path, "M{start:.3} {y:.3} H{offset:.3} ").unwrap();
                        }
                    } else {
                        start.get_or_insert(offset);
                    }
                    offset += advance;
                }
                if let Some(start) = start {
                    write!(path, "M{start:.3} {y:.3} H{offset:.3}").unwrap();
                }
            } else if kind.starts_with("wavy") {
                let count = if kind == "wavyDbl" { 2 } else { 1 };
                let half = thin * 2.;
                let steps = (width / half).ceil() as usize;
                pay(work, steps.saturating_mul(count).saturating_mul(128))?;
                for line in 0..count {
                    let center = y + thin + line as f64 * thin * 3.;
                    write!(path, "M{x:.3} {center:.3} ").unwrap();
                    for step in 0..steps {
                        let start = x + step as f64 * half;
                        let end = (start + half).min(x + width);
                        let fraction = (end - start) / half;
                        let amplitude = thin * if step % 2 == 0 { 1. } else { -1. };
                        // Truncate the final quadratic without changing its wavelength.
                        write!(
                            path,
                            "Q{:.3} {:.3} {end:.3} {:.3} ",
                            (start + end) / 2.,
                            center + 2. * amplitude * fraction,
                            center + 4. * amplitude * fraction * (1. - fraction)
                        )
                        .unwrap();
                    }
                }
            } else {
                if kind == "dbl" {
                    // Strike lines straddle the font center; underlines stay below it.
                    let first = if strike { y - thin } else { y };
                    write!(
                        path,
                        "M{x:.3} {first:.3} H{:.3} M{x:.3} {:.3} H{:.3}",
                        x + width,
                        first + 2. * thin,
                        x + width
                    )
                    .unwrap();
                } else {
                    write!(path, "M{x:.3} {y:.3} H{:.3}", x + width).unwrap();
                }
                let dot = thickness;
                let short = (96. / 25.4_f64).max(dot * 4.);
                dash = match kind {
                    "dotted" | "dottedHeavy" => format!("{dot:.3} {dot:.3}"),
                    "dash" | "dashHeavy" => {
                        format!("{short:.3} {:.3}", (48. / 25.4_f64).max(dot * 1.5))
                    }
                    "dashLong" | "dashLongHeavy" => format!(
                        "{:.3} {:.3}",
                        (192. / 25.4_f64).max(dot * 6.),
                        (96. / 25.4_f64).max(dot * 2.)
                    ),
                    "dotDash" | "dotDashHeavy" => format!("{dot:.3} {dot:.3} {short:.3} {dot:.3}"),
                    "dotDotDash" | "dotDotDashHeavy" => {
                        format!("{dot:.3} {dot:.3} {dot:.3} {dot:.3} {short:.3} {dot:.3}")
                    }
                    _ => String::new(),
                };
            }
            if !path.is_empty() {
                let class = if strike {
                    "drawing-strike"
                } else {
                    "drawing-underline"
                };
                write!(svg, r#"<path class="{class}" d="{path}" fill="none" stroke="{}" stroke-opacity="{:.6}" stroke-width="{thickness:.3}" stroke-dasharray="{dash}" stroke-linecap="butt"/>"#, self.paint, self.opacity).unwrap();
            }
        }
        Ok(())
    }
}

struct Line {
    glyphs: Vec<Glyph>,
    width: f64,
    height: f64,
    ascent: f64,
    align: String,
}

fn line(glyphs: Vec<Glyph>, styles: &[Style], default: usize, align: &str) -> Line {
    let mut size = styles[default].size;
    let mut ascent = 0_f64;
    let width = glyphs.iter().map(|g| g.width).sum();
    for index in std::iter::once(default).chain(glyphs.iter().map(|g| g.style)) {
        let style = &styles[index];
        size = size.max(style.size);
        let face = font(&style.family, style.bold, style.italic);
        ascent = ascent.max(f64::from(face.ascent()) * style.size / f64::from(face.units_per_em()));
    }
    Line {
        glyphs,
        width,
        height: size * 1.2,
        ascent,
        align: align.into(),
    }
}

fn add_text(
    glyphs: &mut Vec<Glyph>,
    value: &str,
    style: usize,
    styles: &[Style],
    work: &mut usize,
) -> Result<(), String> {
    pay(work, value.len().saturating_mul(128).saturating_add(128))?;
    let utf16: Vec<_> = value.encode_utf16().collect();
    for cluster in terminal_png_rust::grapheme::segments(&utf16) {
        let text = String::from_utf16_lossy(cluster);
        let break_after = text.chars().last().is_some_and(|c| c.is_whitespace() || c == '-'
            || matches!(c as u32, 0x2e80..=0xa4cf | 0xac00..=0xd7ff | 0xf900..=0xfaff | 0x20000..=0x323af));
        glyphs.push(Glyph {
            width: width(&text, styles[style].size, font(&styles[style].family, styles[style].bold, styles[style].italic)),
            text,
            style,
            break_after,
        });
    }
    Ok(())
}

fn wrap(
    glyphs: Vec<Glyph>,
    styles: &[Style],
    default: usize,
    align: &str,
    available: f64,
    wrapping: bool,
    stacked: bool,
) -> Vec<Line> {
    let mut lines = Vec::new();
    let mut pending: Vec<Glyph> = Vec::new();
    let mut used = 0.;
    let mut last_break = None;
    for glyph in glyphs {
        if glyph.text.contains(['\n', '\r']) {
            lines.push(line(std::mem::take(&mut pending), styles, default, align));
            used = 0.;
            last_break = None;
            continue;
        }
        if !pending.is_empty() && (stacked || wrapping && used + glyph.width > available) {
            let remaining = if !stacked {
                last_break
                    .filter(|&at| at < pending.len())
                    .map(|at| pending.split_off(at))
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            lines.push(line(std::mem::take(&mut pending), styles, default, align));
            pending = remaining;
            used = pending.iter().map(|g| g.width).sum();
            last_break = None;
        }
        used += glyph.width;
        let can_break = glyph.break_after;
        pending.push(glyph);
        if can_break {
            last_break = Some(pending.len());
        }
    }
    lines.push(line(pending, styles, default, align));
    lines
}

pub(in crate::commands::spreadsheet) fn render(
    book: &Spreadsheet,
    sheet: usize,
    node: &Element,
    theme: &[Node],
    region: [f64; 4],
    ordinal: &str,
    work: &mut usize,
) -> Result<String, String> {
    let Some(body) = child(node, DRAWING, "txBody") else {
        return Ok(String::new());
    };
    let properties = child(body, MAIN, "bodyPr").ok_or("Missing drawing text properties")?;
    let insets = [
        ("lIns", 91440.),
        ("tIns", 45720.),
        ("rIns", 91440.),
        ("bIns", 45720.),
    ]
    .map(|(key, default)| number(properties, key, default).map(|n| n / 9525.));
    let [left, top, right, bottom] = insets;
    let [left, top, right, bottom] = [left?, top?, right?, bottom?];
    let w = (region[2] - region[0] - left - right).max(0.);
    let h = (region[3] - region[1] - top - bottom).max(0.);
    let left = region[0] + left;
    let top = region[1] + top;
    if w == 0. || h == 0. {
        return Ok(String::new());
    }
    let direction = attr(properties, "vert").unwrap_or("horz");
    let (available, extent, transform) = match direction {
        "horz" => (w, h, format!("translate({left:.3} {top:.3})")),
        "vert" => (
            h,
            w,
            format!("translate({:.3} {top:.3}) rotate(90)", left + w),
        ),
        "vert270" => (
            h,
            w,
            format!("translate({left:.3} {:.3}) rotate(-90)", top + h),
        ),
        "wordArtVert" | "wordArtVertRtl" => (w, h, format!("translate({left:.3} {top:.3})")),
        _ => return Err("Drawing text direction cannot be displayed yet".into()),
    };
    let mut fonts = None;
    for element in super::super::super::super::drawings::walk(theme) {
        pay(work, 64)?;
        if element.namespace == MAIN && local(element) == "fontScheme" {
            fonts = Some(element);
            break;
        }
    }
    let reference = child(node, DRAWING, "style").and_then(|e| child(e, MAIN, "fontRef"));
    let name = if reference.and_then(|e| attr(e, "idx")) == Some("major") {
        "+mj-lt"
    } else {
        "+mn-lt"
    };
    let family = family(name, fonts).unwrap_or("Calibri");
    pay(work, family.len().saturating_add(128))?;
    let transparent =
        child(node, DRAWING, "spPr").is_some_and(|shape| child(shape, MAIN, "noFill").is_some());
    let mut default = Style {
        size: 44. / 3.,
        family: family.into(),
        bold: false,
        italic: false,
        underline: "none",
        strike: 0,
        // Default dark theme ink on transparent shapes follows the host palette.
        // Authored accents, transforms, and explicit run colors remain unchanged.
        paint: if transparent {
            "var(--drawing-ink)"
        } else {
            "#000000"
        }
        .into(),
        opacity: 1.,
    };
    if let Some(reference) = reference {
        let automatic = child(reference, MAIN, "schemeClr").is_some_and(|e| {
            matches!(attr(e, "val"), Some("dk1" | "tx1")) && children(e).next().is_none()
        });
        if !(transparent && automatic) && children(reference).any(|e| e.namespace == MAIN) {
            (default.paint, default.opacity) = color(reference, theme, None)?;
        }
    }
    let list = child(body, MAIN, "lstStyle");
    let default_properties = list.and_then(|e| child(e, MAIN, "defPPr"));
    let default = styled(
        &default,
        default_properties.and_then(|e| child(e, MAIN, "defRPr")),
        theme,
        fonts,
        reference,
        work,
    )?;
    let mut linked = if let Some(source) = attr(node, "textlink").filter(|s| !s.trim().is_empty()) {
        let budget = *work / 8;
        pay(work, budget.saturating_mul(2))?;
        let text = match book.resolve_ranges(&[(source, (sheet, 0, 0))], budget) {
            Ok(ranges) if ranges.len() == 1 => {
                let (sheet, [row, column, _, _]) = ranges[0];
                book.display(sheet, row, column, budget)?
            }
            Err(error) if error.contains("limit") => return Err(error),
            Err(error) if error.starts_with('#') => error,
            _ => "#REF!".into(),
        };
        Some(text)
    } else {
        None
    };
    let linked_body = linked.is_some();
    let mut styles = vec![default];
    let mut lines = Vec::new();
    for paragraph in children(body).filter(|e| e.namespace == MAIN && local(e) == "p") {
        if linked_body && linked.is_none() {
            break;
        }
        pay(work, 256)?;
        let paragraph_properties = child(paragraph, MAIN, "pPr");
        let level = paragraph_properties
            .and_then(|e| attr(e, "lvl"))
            .unwrap_or("0")
            .parse::<u8>()
            .map_err(|_| "Invalid drawing text level")?;
        if level > 8 {
            return Err("Invalid drawing text level".into());
        }
        let level_properties = list.and_then(|e| child(e, MAIN, &format!("lvl{}pPr", level + 1)));
        let align = paragraph_properties
            .and_then(|p| attr(p, "algn"))
            .unwrap_or("l");
        let base = styled(
            &styles[0],
            level_properties.and_then(|e| child(e, MAIN, "defRPr")),
            theme,
            fonts,
            reference,
            work,
        )?;
        let base = styled(
            &base,
            paragraph_properties.and_then(|p| child(p, MAIN, "defRPr")),
            theme,
            fonts,
            reference,
            work,
        )?;
        let empty = styled(
            &base,
            child(paragraph, MAIN, "endParaRPr"),
            theme,
            fonts,
            reference,
            work,
        )?;
        let default = styles.len();
        styles.push(empty);
        let mut glyphs = Vec::new();
        for run in children(paragraph)
            .filter(|e| e.namespace == MAIN && matches!(local(e), "r" | "fld" | "br"))
        {
            pay(work, 256)?;
            let index = styles.len();
            styles.push(styled(
                &base,
                child(run, MAIN, "rPr"),
                theme,
                fonts,
                reference,
                work,
            )?);
            if let Some(value) = linked.take() {
                add_text(&mut glyphs, &value, index, &styles, work)?;
                break;
            }
            if local(run) == "br" {
                add_text(&mut glyphs, "\n", index, &styles, work)?;
                continue;
            }
            if let Some(value) = child(run, MAIN, "t") {
                for node in &value.children {
                    if let Node::Text(value, _) | Node::Cdata(value) = node {
                        add_text(&mut glyphs, value, index, &styles, work)?;
                    }
                }
            }
        }
        if let Some(value) = linked.take() {
            add_text(&mut glyphs, &value, default, &styles, work)?;
        }
        lines.extend(wrap(
            glyphs,
            &styles,
            default,
            align,
            available,
            attr(properties, "wrap") != Some("none"),
            matches!(direction, "wordArtVert" | "wordArtVertRtl"),
        ));
    }
    let total: f64 = lines.iter().map(|line| line.height).sum();
    let block_width = lines
        .iter()
        .map(|line| line.width)
        .fold(0., f64::max)
        .min(available);
    let center = flag(Some(properties), "anchorCtr");
    let layout_width = if center { block_width } else { available };
    let x = if center {
        (available - block_width) / 2.
    } else {
        0.
    };
    let anchor = attr(properties, "anchor").unwrap_or("t");
    let mut y = match anchor {
        "ctr" => (extent - total) / 2.,
        "b" => extent - total,
        _ => 0.,
    }
    .max(0.);
    let extra = if matches!(anchor, "just" | "dist") && lines.len() > 1 {
        (extent - total).max(0.) / (lines.len() - 1) as f64
    } else {
        0.
    };
    let mut svg = format!(
        r#"<style>.drawing-auto-ink{{--drawing-ink:#000000}}@media(prefers-color-scheme:dark){{.drawing-auto-ink{{--drawing-ink:#EEEEEE}}}}</style><defs><clipPath id="shape-text-{ordinal}"><rect x="{left:.3}" y="{top:.3}" width="{w:.3}" height="{h:.3}"/></clipPath></defs><g class="drawing-auto-ink" clip-path="url(#shape-text-{ordinal})"><g transform="{transform}">"#
    );
    for line in lines {
        let mut x = x + match line.align.as_str() {
            "ctr" => (layout_width - line.width) / 2.,
            "r" => layout_width - line.width,
            _ => 0.,
        }
        .max(0.);
        let baseline = y + line.ascent;
        let mut start = 0;
        while start < line.glyphs.len() {
            let style = &styles[line.glyphs[start].style];
            let mut end = start + 1;
            while end < line.glyphs.len() && line.glyphs[end].style == line.glyphs[start].style {
                end += 1;
            }
            let value: String = line.glyphs[start..end]
                .iter()
                .map(|g| g.text.as_str())
                .collect();
            let width: f64 = line.glyphs[start..end].iter().map(|g| g.width).sum();
            pay(
                work,
                value
                    .len()
                    .saturating_mul(6)
                    .saturating_add(style.family.len())
                    .saturating_add(512),
            )?;
            let decoration = match (style.underline == "sng", style.strike == 1) {
                (true, true) => "underline line-through",
                (true, false) => "underline",
                (false, true) => "line-through",
                _ => "none",
            };
            // Inline fill also isolates the shape from a preview's grid text CSS.
            write!(svg, r#"<text style="fill:{}" x="{x:.3}" y="{baseline:.3}" xml:space="preserve" font-family="{},{}" font-size="{:.3}" font-weight="{}" font-style="{}" text-decoration="{decoration}" fill="{}" fill-opacity="{:.6}" textLength="{width:.3}" lengthAdjust="spacingAndGlyphs">{}</text>"#,
                style.paint, xml_escape_text(&style.family), fallback(&style.family), style.size, if style.bold {700} else {400}, if style.italic {"italic"} else {"normal"}, style.paint, style.opacity, xml_escape_text(&value)).unwrap();
            Decoration { underline: style.underline, strike: style.strike, size: style.size,
                font: font(&style.family, style.bold, style.italic), paint: &style.paint, opacity: style.opacity }
                .draw(line.glyphs[start..end].iter().map(|g| (g.text.chars().all(char::is_whitespace), g.width)),
                    [x, baseline, width], &mut svg, work)?;
            x += width;
            start = end;
        }
        y += line.height + extra;
    }
    svg.push_str("</g></g>");
    Ok(svg)
}
