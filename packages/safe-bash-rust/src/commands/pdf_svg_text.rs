//! SVG text uses the same font coverage, metrics and embedded resources as documents.
use super::*;
#[path = "pdf_svg_decoration.rs"]
mod decoration;
use std::fmt::Write;
use std::sync::OnceLock;
use terminal_png_rust::font::Font;

fn face(index: usize) -> &'static Font<'static> {
    static FONTS: [OnceLock<Font<'static>>; pdf_ast_rust::FONT_DATA.len()] =
        [const { OnceLock::new() }; pdf_ast_rust::FONT_DATA.len()];
    FONTS[index]
        .get_or_init(|| Font::new(pdf_ast_rust::FONT_DATA[index]).expect("bundled PDF font"))
}

#[derive(Default)]
pub(super) struct Fonts {
    glyphs: BTreeMap<usize, BTreeMap<char, u16>>,
}
impl Fonts {
    fn glyph(
        &mut self,
        character: char,
        attrs: &BTreeMap<String, String>,
        size: f64,
        work: &mut usize,
    ) -> Result<(usize, u16, f64), String> {
        if size == 0. {
            return Ok((0, 0, 0.));
        }
        if !size.is_finite() || size < 0. {
            return Err("Invalid SVG font size".into());
        }
        if attrs.get("direction").is_some_and(|v| v != "ltr")
            || attrs
                .get("unicode-bidi")
                .is_some_and(|v| !matches!(v.as_str(), "normal" | "embed"))
        {
            return Err("Unsupported SVG text direction".into());
        }
        let preferred = preferred_font(attrs)?;
        *work = work.checked_sub(64).ok_or("SVG text exceeds limit")?;
        let selected = std::iter::once(preferred)
            .chain(0..pdf_ast_rust::FONT_DATA.len())
            .find(|&index| face(index).glyph_index(character as u32) != 0)
            .ok_or_else(|| format!("Unsupported SVG text character U+{:04X}", character as u32))?;
        let font = face(selected);
        let advance = f64::from(font.advance(font.glyph_index(character as u32))?) * size
            / f64::from(font.units_per_em());
        if advance <= 0. {
            return Err(format!(
                "Unsupported SVG text nonadvancing character U+{:04X}",
                character as u32
            ));
        }
        let glyphs = match self.glyphs.entry(selected) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                *work = work
                    .checked_sub(pdf_ast_rust::FONT_DATA[selected].len())
                    .ok_or("SVG fonts exceed limit")?;
                entry.insert(BTreeMap::new())
            }
        };
        let next = glyphs.len() + 1;
        let cid = match glyphs.entry(character) {
            std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
            std::collections::btree_map::Entry::Vacant(entry) => *entry
                .insert(u16::try_from(next).map_err(|_| "SVG text contains too many characters")?),
        };
        if !advance.is_finite() {
            return Err("SVG text width exceeds numeric range".into());
        }
        Ok((selected, cid, advance))
    }

    pub(super) fn objects(
        self,
        first: usize,
        work: &mut usize,
    ) -> Result<(String, Vec<Vec<u8>>), String> {
        let mut resources = String::new();
        let mut objects = Vec::new();
        for (index, glyphs) in self.glyphs {
            let limits = pdf_ast_rust::PdfLimits {
                output_bytes: *work,
                font_bytes: pdf_ast_rust::FONT_DATA[index].len(),
                fonts: 1,
                glyphs: glyphs.len(),
                objects: 6,
                ..Default::default()
            };
            let (id, bodies) =
                mcp_protocol_rust::cooperate::block_on(pdf_ast_rust::serialize_font_objects_async(
                    pdf_ast_rust::FONT_NAMES[index],
                    pdf_ast_rust::FONT_DATA[index],
                    &glyphs,
                    first + objects.len(),
                    &limits,
                ))
                .map_err(|e| format!("Unsupported SVG text: {e}"))?;
            for body in &bodies {
                *work = work
                    .checked_sub(body.len())
                    .ok_or("SVG fonts exceed limit")?;
            }
            writeln!(resources, "/F{index} {id} 0 R").unwrap();
            objects.extend(bodies);
        }
        Ok((resources, objects))
    }
}

fn preferred_font(attrs: &BTreeMap<String, String>) -> Result<usize, String> {
    let bold = match attrs
        .get("font-weight")
        .map(String::as_str)
        .unwrap_or("normal")
    {
        "normal" => false,
        "bold" => true,
        value => match value.parse::<u16>() {
            Ok(weight @ 1..=1000) => weight >= 600,
            _ => return Err("Unsupported SVG text font weight".into()),
        },
    };
    let italic = match attrs
        .get("font-style")
        .map(String::as_str)
        .unwrap_or("normal")
    {
        "normal" => false,
        "italic" | "oblique" => true,
        _ => return Err("Unsupported SVG text font style".into()),
    };
    let family = attrs.get("font-family").map_or("serif", String::as_str);
    let preferred = pdf_ast_rust::builtin_font(family, bold, italic)?;
    if preferred == 8 && (bold || italic) {
        return Err("Unsupported SVG text font style for the selected family".into());
    }
    Ok(preferred)
}

// Position lists address characters across descendant spans. Resolve them after
// whitespace processing so indentation never consumes an authored coordinate.
struct Span {
    attrs: BTreeMap<String, String>,
    parent: Option<usize>,
    positions: [Vec<f64>; 4],
    consumed: usize,
    range: std::ops::Range<usize>,
}
struct Character {
    value: char,
    span: usize,
    preserve: bool,
}
fn collect(
    node: &SvgEl,
    parent: Option<usize>,
    preserve: bool,
    viewport: [f64; 2],
    spans: &mut Vec<Span>,
    characters: &mut Vec<Character>,
    work: &mut usize,
) -> Result<(), String> {
    let mut attrs = attributes(node);
    if node.name.rsplit(':').next() == Some("a") {
        attrs.remove("textLength");
    }
    if attrs.get("display").is_some_and(|s| s == "none") {
        return Ok(());
    }
    let preserve = match node.get_attr("xml:space") {
        Some("preserve") => true,
        Some("default") => false,
        _ => preserve,
    };
    let mut positions = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    for (index, key) in ["x", "y", "dx", "dy"].iter().enumerate() {
        if let Some(source) = attrs.get(*key) {
            for value in source
                .split(|c: char| c == ',' || c.is_ascii_whitespace())
                .filter(|s| !s.is_empty())
            {
                *work = work.checked_sub(16).ok_or("SVG text exceeds limit")?;
                positions[index].push(length(Some(&value.to_owned()), 0., viewport[index % 2])?);
            }
        }
    }
    if parent.is_some() {
        for key in ["transform", "clip-path", "mask", "filter", "rotate"] {
            if attrs
                .get(key)
                .is_some_and(|v| !v.is_empty() && v != "none" && v != "0")
            {
                return Err(format!("Unsupported SVG text span {key}"));
            }
        }
    }
    if parent.is_some() && attrs.get("opacity").is_some_and(|v| v.parse::<f64>().ok() != Some(1.)) {
        return Err("Unsupported SVG text opacity".into());
    }
    let index = spans.len();
    spans.push(Span {
        attrs,
        parent,
        positions,
        consumed: 0,
        range: characters.len()..characters.len(),
    });
    for child in &node.children {
        match child {
            SvgChild::Text(source) => {
                for mut value in xml_unescape_str(source).chars() {
                    *work = work.checked_sub(32).ok_or("SVG text exceeds limit")?;
                    if !preserve && matches!(value, '\r' | '\n') {
                        continue;
                    }
                    if matches!(value, '\r' | '\n' | '\t') {
                        value = ' ';
                    }
                    if !preserve && value == ' ' && characters.last().is_none_or(|c| c.value == ' ')
                    {
                        continue;
                    }
                    characters.push(Character {
                        value,
                        span: index,
                        preserve,
                    });
                }
            }
            SvgChild::El(child) => match child.name.rsplit(':').next().unwrap_or(&child.name) {
                "tspan" | "a" => collect(
                    child,
                    Some(index),
                    preserve,
                    viewport,
                    spans,
                    characters,
                    work,
                )?,
                "title" | "desc" | "metadata" => {}
                other => return Err(format!("Unsupported SVG text child {other}")),
            },
        }
    }
    spans[index].range.end = characters.len();
    Ok(())
}

pub(super) fn paint_tree(
    node: &SvgEl,
    fonts: &mut Fonts,
    preserve: bool,
    viewport: [f64; 2],
    ops: &mut Vec<String>,
    states: &mut Vec<[f64; 2]>,
    work: &mut usize,
) -> Result<Option<[f64; 4]>, String> {
    let mut spans = Vec::new();
    let mut characters = Vec::new();
    collect(
        node,
        None,
        preserve,
        viewport,
        &mut spans,
        &mut characters,
        work,
    )?;
    if characters
        .last()
        .is_some_and(|c| !c.preserve && c.value == ' ')
    {
        characters.pop();
    }
    let mut glyphs = Vec::new();
    let mut cursor = [0., 0.];
    for character in characters {
        let mut position = [None; 4];
        let mut ancestor = Some(character.span);
        while let Some(index) = ancestor {
            *work = work.checked_sub(16).ok_or("SVG text exceeds limit")?;
            let span = &mut spans[index];
            for (axis, value) in position.iter_mut().enumerate() {
                if value.is_none() {
                    *value = span.positions[axis].get(span.consumed).copied();
                }
            }
            span.consumed += 1;
            ancestor = span.parent;
        }
        *work = work
            .checked_sub(std::mem::size_of::<Glyph>())
            .ok_or("SVG text exceeds limit")?;
        let attrs = &spans[character.span].attrs;
        let size = length(attrs.get("font-size"), 16., 16.)?;
        let (font, cid, width) = fonts.glyph(character.value, attrs, size, work)?;
        let spacing = |key: &str| -> Result<f64, String> {
            match attrs.get(key) {
                None => Ok(0.),
                Some(value) if value == "normal" => Ok(0.),
                Some(value) if value.ends_with("em") => value[..value.len() - 2]
                    .parse::<f64>()
                    .map(|v| v * size)
                    .map_err(|_| "Invalid SVG text spacing".into()),
                Some(value) => length(Some(value), 0., size),
            }
        };
        let advance = width
            + spacing("letter-spacing")?
            + if matches!(character.value, ' ' | '\u{00a0}') {
                spacing("word-spacing")?
            } else {
                0.
            };
        cursor[0] += position[2].unwrap_or(0.);
        cursor[1] += position[3].unwrap_or(0.);
        glyphs.push(Glyph {
            font,
            cid,
            width,
            advance,
            size,
            x: cursor[0],
            y: cursor[1],
            scale: 1.,
            span: character.span,
            position,
            group: glyphs.len(),
        });
        cursor[0] += advance;
        if !cursor.iter().all(|v| v.is_finite()) {
            return Err("SVG text position exceeds numeric range".into());
        }
    }
    // Resolve descendants before parents, treating an already fitted descendant
    // as one spacing unit. Absolute x/y positions are applied afterwards, as in
    // SVG's text layout algorithm, so a new line keeps its authored origin.
    for span in spans.iter().rev() {
        let Some(target) = span
            .attrs
            .get("textLength")
            .and_then(|v| length(Some(v), 0., viewport[0]).ok())
            .filter(|v| *v > 0.)
        else {
            continue;
        };
        let start = span.range.start.min(glyphs.len());
        let end = span.range.end.min(glyphs.len());
        if start == end {
            continue;
        }
        *work = work
            .checked_sub((glyphs.len() - start).saturating_mul(32))
            .ok_or("SVG text fitting exceeds limit")?;
        let (left, right) = extents(&glyphs[start..end]);
        let width = right - left;
        if !width.is_finite() {
            return Err("SVG text width exceeds numeric range".into());
        }
        if width <= 0. {
            continue;
        }
        let delta = target - width;
        if span
            .attrs
            .get("lengthAdjust")
            .is_some_and(|v| v == "spacingAndGlyphs")
        {
            let factor = target / width;
            for glyph in &mut glyphs[start..end] {
                glyph.x = left + (glyph.x - left) * factor;
                glyph.advance *= factor;
                glyph.scale *= factor;
            }
        } else {
            let groups = 1 + glyphs[start..end]
                .windows(2)
                .filter(|pair| pair[0].group != pair[1].group)
                .count();
            if groups < 2 {
                continue;
            }
            let extra = delta / (groups - 1) as f64;
            let mut previous = glyphs[start].group;
            let mut shift = 0.;
            for glyph in &mut glyphs[start..end] {
                if previous != glyph.group {
                    shift += extra;
                }
                previous = glyph.group;
                glyph.x += shift;
            }
        }
        for glyph in &mut glyphs[start..end] {
            glyph.group = start;
        }
        for glyph in &mut glyphs[end..] {
            glyph.x += delta;
        }
    }
    let mut shift = [0., 0.];
    for glyph in &mut glyphs {
        if let Some(x) = glyph.position[0] {
            shift[0] = x + glyph.position[2].unwrap_or(0.) - glyph.x;
        }
        if let Some(y) = glyph.position[1] {
            shift[1] = y + glyph.position[3].unwrap_or(0.) - glyph.y;
        }
        glyph.x += shift[0];
        glyph.y += shift[1];
    }
    let mut start = 0;
    while start < glyphs.len() {
        let end = (start + 1..glyphs.len())
            .find(|&i| glyphs[i].position[0].is_some() || glyphs[i].position[1].is_some())
            .unwrap_or(glyphs.len());
        let (left, right) = extents(&glyphs[start..end]);
        let anchor = spans[glyphs[start].span]
            .attrs
            .get("text-anchor")
            .map(String::as_str)
            .unwrap_or("start");
        let shift = glyphs[start].x
            - match anchor {
                "middle" => left + (right - left) / 2.,
                "end" => right,
                _ => left,
            };
        for glyph in &mut glyphs[start..end] {
            glyph.x += shift;
        }
        start = end;
    }
    for glyph in &glyphs {
        if ![
            glyph.x,
            glyph.y,
            glyph.scale,
            glyph.advance,
            glyph.width * glyph.scale,
        ]
        .iter()
        .all(|v| v.is_finite())
        {
            return Err("SVG text position exceeds numeric range".into());
        }
    }
    let mut bounds = None;
    for glyph in &glyphs {
        let font = face(glyph.font);
        let scale = glyph.size / f64::from(font.units_per_em());
        super::bounds::union(
            &mut bounds,
            [
                glyph.x.min(glyph.x + glyph.advance),
                glyph.y - f64::from(font.ascent()) * scale,
                glyph.x.max(glyph.x + glyph.advance),
                glyph.y - f64::from(font.descent()) * scale,
            ],
        );
    }
    decoration::paint(&spans, &glyphs, false, ops, states, work)?;
    let mut start = 0;
    while start < glyphs.len() {
        let glyph = &glyphs[start];
        let attrs = &spans[glyph.span].attrs;
        if glyph.size == 0.
            || attrs
                .get("visibility")
                .is_some_and(|v| matches!(v.as_str(), "hidden" | "collapse"))
            || attrs.get("fill").is_some_and(|v| v == "none")
        {
            start += 1;
            continue;
        }
        if attrs
            .get("stroke")
            .is_some_and(|v| !v.is_empty() && v != "none")
        {
            return Err("Unsupported SVG text stroke".into());
        }
        let mut codes = format!("{:04X}", glyph.cid);
        let mut end = start + 1;
        let mut next_x = glyph.x + glyph.width * glyph.scale;
        while let Some(next) = glyphs.get(end) {
            if next.span != glyph.span
                || next.font != glyph.font
                || next.scale != glyph.scale
                || next.y != glyph.y
                || (next.x - next_x).abs() > 1e-8
            {
                break;
            }
            write!(codes, "{:04X}", next.cid).unwrap();
            next_x += next.width * next.scale;
            end += 1;
        }
        ops.push("q".into());
        let fill = attrs.get("fill").map_or("black", String::as_str);
        paint_alpha(attrs, Some(fill), None, states, ops, work)?;
        ops.extend([
            color(fill, "rg")?,
            "BT".into(),
            format!("/F{} {} Tf", glyph.font, num(glyph.size)),
            op(&[glyph.scale, 0., 0., -1., glyph.x, glyph.y], "Tm"),
            format!("<{codes}> Tj"),
            "ET".into(),
            "Q".into(),
        ]);
        start = end;
    }
    decoration::paint(&spans, &glyphs, true, ops, states, work)?;
    Ok(bounds)
}

struct Glyph {
    font: usize,
    cid: u16,
    width: f64,
    advance: f64,
    size: f64,
    x: f64,
    y: f64,
    scale: f64,
    span: usize,
    position: [Option<f64>; 4],
    group: usize,
}
fn extents(glyphs: &[Glyph]) -> (f64, f64) {
    glyphs
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(left, right), g| {
            (
                left.min(g.x).min(g.x + g.advance),
                right.max(g.x).max(g.x + g.advance),
            )
        })
}
