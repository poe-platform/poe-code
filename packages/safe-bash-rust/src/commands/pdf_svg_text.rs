//! SVG text uses the same font coverage, metrics and embedded resources as documents.
use super::*;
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
    pub(super) fn paint(
        &mut self,
        text: &str,
        attrs: &BTreeMap<String, String>,
        [x, y, size]: [f64; 3],
        ops: &mut Vec<String>,
        work: &mut usize,
    ) -> Result<f64, String> {
        if text.is_empty() || size == 0. {
            return Ok(0.);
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
        let mut runs: Vec<(usize, f64, String)> = Vec::new();
        let mut width = 0.;
        for character in text.chars() {
            *work = work.checked_sub(64).ok_or("SVG text exceeds limit")?;
            let selected = std::iter::once(preferred)
                .chain(0..pdf_ast_rust::FONT_DATA.len())
                .find(|&index| face(index).glyph_index(character as u32) != 0)
                .ok_or_else(|| {
                    format!("Unsupported SVG text character U+{:04X}", character as u32)
                })?;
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
                std::collections::btree_map::Entry::Vacant(entry) => *entry.insert(
                    u16::try_from(next).map_err(|_| "SVG text contains too many characters")?,
                ),
            };
            if runs.last().is_none_or(|(index, _, _)| *index != selected) {
                runs.push((selected, width, String::new()));
            }
            write!(&mut runs.last_mut().unwrap().2, "{cid:04X}").unwrap();
            width += advance;
            if !width.is_finite() {
                return Err("SVG text width exceeds numeric range".into());
            }
        }
        if attrs
            .get("visibility")
            .is_some_and(|v| v == "hidden" || v == "collapse")
            || attrs.get("fill").is_some_and(|v| v == "none")
        {
            return Ok(width);
        }
        if attrs
            .get("stroke")
            .is_some_and(|v| !v.is_empty() && v != "none")
        {
            return Err("Unsupported SVG text stroke".into());
        }
        ops.extend([
            "q".into(),
            color(attrs.get("fill").map_or("black", String::as_str), "rg")?,
            "BT".into(),
        ]);
        for (font, offset, codes) in runs {
            ops.extend([
                format!("/F{font} {} Tf", num(size)),
                op(&[1., 0., 0., -1., x + offset, y], "Tm"),
                format!("<{codes}> Tj"),
            ]);
        }
        ops.extend(["ET".into(), "Q".into()]);
        Ok(width)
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

// Position lists address characters across descendant spans. Resolve them after
// whitespace processing so indentation never consumes an authored coordinate.
struct Span {
    attrs: BTreeMap<String, String>,
    parent: Option<usize>,
    positions: [Vec<f64>; 4],
    consumed: usize,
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
    let attrs = attributes(node);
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
    for key in ["opacity", "fill-opacity", "stroke-opacity"] {
        if attrs
            .get(key)
            .is_some_and(|v| v.parse::<f64>().ok() != Some(1.))
        {
            return Err(format!("Unsupported SVG text {key}"));
        }
    }
    let index = spans.len();
    spans.push(Span {
        attrs,
        parent,
        positions,
        consumed: 0,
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
    Ok(())
}

pub(super) fn paint_tree(
    node: &SvgEl,
    fonts: &mut Fonts,
    preserve: bool,
    viewport: [f64; 2],
    ops: &mut Vec<String>,
    work: &mut usize,
) -> Result<(), String> {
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
    let mut cursor = [0., 0.];
    let mut chunk: Option<(f64, String)> = None;
    let mut chunk_ops = Vec::new();
    let mut run = String::new();
    let mut run_span = 0;
    fn flush_run(
        run: &mut String,
        span: &Span,
        cursor: &mut [f64; 2],
        fonts: &mut Fonts,
        ops: &mut Vec<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        if run.is_empty() {
            return Ok(());
        }
        let size = length(span.attrs.get("font-size"), 16., 16.)?;
        let width = fonts.paint(run, &span.attrs, [cursor[0], cursor[1], size], ops, work)?;
        cursor[0] += width;
        if !cursor[0].is_finite() {
            return Err("SVG text position exceeds numeric range".into());
        }
        run.clear();
        Ok(())
    }
    fn flush_chunk(
        chunk: &mut Option<(f64, String)>,
        cursor: &mut [f64; 2],
        chunk_ops: &mut Vec<String>,
        ops: &mut Vec<String>,
    ) -> Result<(), String> {
        if let Some((start, anchor)) = chunk.take() {
            let shift = match anchor.as_str() {
                "middle" => (cursor[0] - start) / 2.,
                "end" => cursor[0] - start,
                _ => 0.,
            };
            if !shift.is_finite() || !(cursor[0] - shift).is_finite() {
                return Err("SVG text position exceeds numeric range".into());
            }
            ops.push("q".into());
            if shift != 0. {
                ops.push(op(&[1., 0., 0., 1., -shift, 0.], "cm"));
            }
            ops.append(chunk_ops);
            ops.push("Q".into());
            cursor[0] -= shift;
        }
        Ok(())
    }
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
        if character.span != run_span || position.iter().any(Option::is_some) {
            flush_run(
                &mut run,
                &spans[run_span],
                &mut cursor,
                fonts,
                &mut chunk_ops,
                work,
            )?;
        }
        if position[0].is_some() || position[1].is_some() {
            flush_chunk(&mut chunk, &mut cursor, &mut chunk_ops, ops)?;
        }
        for axis in 0..2 {
            if let Some(value) = position[axis] {
                cursor[axis] = value;
            }
            cursor[axis] += position[axis + 2].unwrap_or(0.);
            if !cursor[axis].is_finite() {
                return Err("SVG text position exceeds numeric range".into());
            }
        }
        if chunk.is_none() {
            chunk = Some((
                cursor[0],
                spans[character.span]
                    .attrs
                    .get("text-anchor")
                    .cloned()
                    .unwrap_or("start".into()),
            ));
        }
        run_span = character.span;
        run.push(character.value);
    }
    flush_run(
        &mut run,
        &spans[run_span],
        &mut cursor,
        fonts,
        &mut chunk_ops,
        work,
    )?;
    flush_chunk(&mut chunk, &mut cursor, &mut chunk_ops, ops)?;
    Ok(())
}
