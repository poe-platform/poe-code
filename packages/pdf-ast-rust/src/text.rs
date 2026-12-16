//! OpenType shaping and Unicode bidi ordering. Font data is supplied by the caller.
use super::*;
use rustybuzz::{Direction as ShapeDirection, Face, UnicodeBuffer};
use unicode_bidi::{BidiInfo, Level};
use unicode_script::{Script, UnicodeScript};
use unicode_segmentation::UnicodeSegmentation;

pub(super) fn control(c: char) -> bool {
    matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}
pub(super) fn needs_shaping(text: &str) -> bool {
    text.chars()
        .any(|c| admit_text_scalar(c).is_err() || control(c))
}
pub(super) fn visible(text: &str) -> String {
    text.chars().filter(|&c| !control(c)).collect()
}

#[derive(Clone, Debug)]
pub(super) struct Glyph {
    pub id: u16,
    pub source: String,
    pub cluster: std::ops::Range<usize>,
    pub x: f64,
    pub y: f64,
    pub advance: f64,
}

/// Positions are in ems; clusters refer to UTF-8 offsets in the logical input.
pub(super) async fn shape(
    bytes: &[u8],
    text: &str,
    level: Option<Level>,
) -> Result<Vec<Glyph>, String> {
    // Keep emoji sequences outside the monochrome-outline contract. Do not let
    // default-ignorable selectors turn an unsupported sequence into a false success.
    if text
        .chars()
        .any(|c| matches!(c, '\u{fe0e}' | '\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}'))
        || text.contains('\u{200d}') && text.chars().any(|c| c as u32 >= 0x1f000)
    {
        return Err("Unsupported PDF emoji sequence".into());
    }
    let face = Face::from_slice(bytes, 0).ok_or("Invalid PDF shaping font")?;
    let scale = 1. / f64::from(face.units_per_em());
    let bidi = BidiInfo::new(text, level);
    let mut result = Vec::new();
    let mut x = 0.;
    for paragraph in &bidi.paragraphs {
        let (levels, runs) = bidi.visual_runs(paragraph, paragraph.range.clone());
        for run in runs {
            let rtl = levels[run.start].is_rtl();
            // Common/inherited characters stay with their script's context. Shape
            // distinct scripts separately even when one font covers all of them.
            let mut scripts: Vec<(std::ops::Range<usize>, Script)> = Vec::new();
            for (offset, c) in text[run.clone()].char_indices() {
                let start = run.start + offset;
                let script = c.script();
                let specific =
                    !matches!(script, Script::Common | Script::Inherited | Script::Unknown);
                if let Some((range, previous)) = scripts.last_mut() {
                    if !specific
                        || *previous == script
                        || matches!(
                            previous,
                            Script::Common | Script::Inherited | Script::Unknown
                        )
                    {
                        range.end = start + c.len_utf8();
                        if specific {
                            *previous = script;
                        }
                        continue;
                    }
                }
                scripts.push((start..start + c.len_utf8(), script));
            }
            if rtl {
                scripts.reverse();
            }
            for (range, _) in scripts {
                yield_now().await;
                let mut buffer = UnicodeBuffer::new();
                buffer.push_str(&text[range.clone()]);
                buffer.set_direction(if rtl {
                    ShapeDirection::RightToLeft
                } else {
                    ShapeDirection::LeftToRight
                });
                buffer.guess_segment_properties();
                let shaped = rustybuzz::shape(&face, &[], buffer);
                let infos = shaped.glyph_infos();
                let mut boundaries: Vec<usize> = infos
                    .iter()
                    .map(|g| range.start + g.cluster as usize)
                    .collect();
                boundaries.push(range.end);
                boundaries.sort_unstable();
                boundaries.dedup();
                let mut previous = None;
                for (i, (info, position)) in infos.iter().zip(shaped.glyph_positions()).enumerate()
                {
                    if i % 256 == 0 {
                        yield_now().await;
                    }
                    let start = range.start + info.cluster as usize;
                    let end = boundaries[boundaries.binary_search(&start).unwrap() + 1];
                    let source = visible(&text[start..end]);
                    if source.is_empty() {
                        continue;
                    }
                    if info.glyph_id == 0 {
                        return Err(format!("PDF font does not cover shaped text {source:?}"));
                    }
                    result.push(Glyph {
                        id: info.glyph_id as u16,
                        source: if previous == Some(start) {
                            String::new()
                        } else {
                            source
                        },
                        cluster: start..end,
                        x: x + f64::from(position.x_offset) * scale,
                        y: f64::from(position.y_offset) * scale,
                        advance: f64::from(position.x_advance) * scale,
                    });
                    x += f64::from(position.x_advance) * scale;
                    previous = Some(start);
                }
            }
        }
    }
    Ok(result)
}

/// Preserve scope controls until bidi levels have been resolved across the whole
/// paragraph, including adjacent styles and embedded objects.
pub(super) async fn inlines(inlines: &[Inline]) -> Vec<std::borrow::Cow<'_, Inline>> {
    use std::borrow::Cow;
    let mut inspect = vec![inlines.iter()];
    let mut complex = false;
    while let Some(iter) = inspect.last_mut() {
        match iter.next() {
            Some(Inline::Text { text, .. }) => complex |= needs_shaping(text),
            Some(Inline::Direction {
                direction,
                override_order,
                inlines,
            }) => {
                complex |= *direction == Direction::Rtl || *override_order;
                inspect.push(inlines.iter());
            }
            Some(_) => {}
            None => {
                inspect.pop();
            }
        }
    }
    if !complex {
        return direction_inlines(inlines)
            .await
            .into_iter()
            .map(Cow::Borrowed)
            .collect();
    }
    let mut pending = vec![(inlines.iter(), false)];
    let mut out = Vec::new();
    while let Some((iter, close)) = pending.last_mut() {
        yield_now().await;
        match iter.next() {
            Some(Inline::Direction {
                direction,
                override_order,
                inlines,
            }) => {
                let mut text = String::from(if *direction == Direction::Rtl {
                    "\u{2067}"
                } else {
                    "\u{2066}"
                });
                if *override_order {
                    text.push(if *direction == Direction::Rtl {
                        '\u{202e}'
                    } else {
                        '\u{202d}'
                    });
                }
                out.push(Cow::Owned(Inline::Text {
                    text,
                    style: TextStyle::default(),
                }));
                pending.push((inlines.iter(), *override_order));
            }
            Some(inline) => out.push(Cow::Borrowed(inline)),
            None => {
                let override_order = *close;
                pending.pop();
                if !pending.is_empty() {
                    out.push(Cow::Owned(Inline::Text {
                        text: if override_order {
                            "\u{202c}\u{2069}"
                        } else {
                            "\u{2069}"
                        }
                        .into(),
                        style: TextStyle::default(),
                    }));
                }
            }
        }
    }
    out
}

impl Layout<'_> {
    pub(super) async fn shape_atoms(&mut self, atoms: Vec<Atom>) -> Result<Vec<Atom>, String> {
        let mut text = String::new();
        let mut offsets = Vec::with_capacity(atoms.len());
        for atom in &atoms {
            offsets.push(text.len());
            text.push(match atom.content {
                Content::Char(c) => c,
                Content::Break => '\n',
                _ => '\u{fffc}',
            });
        }
        let bidi = BidiInfo::new(
            &text,
            Some({
                if self.direction == Direction::Rtl {
                    Level::rtl()
                } else {
                    Level::ltr()
                }
            }),
        );
        let mut atoms = atoms;
        for (i, atom) in atoms.iter_mut().enumerate() {
            atom.level = bidi.levels[offsets[i]];
        }
        for paragraph in &bidi.paragraphs {
            let start = offsets.partition_point(|&offset| offset < paragraph.range.start);
            let end = offsets.partition_point(|&offset| offset < paragraph.range.end);
            for atom in &mut atoms[start..end] {
                atom.paragraph_rtl = paragraph.level.is_rtl();
            }
        }
        // Choose one face for each grapheme, so a mark cannot accidentally move
        // to a different fallback font from its base character.
        let mut start = 0;
        for (offset, grapheme) in text.grapheme_indices(true) {
            while start < offsets.len() && offsets[start] < offset {
                start += 1;
            }
            let end = offsets.partition_point(|&position| position < offset + grapheme.len());
            if start == end
                || atoms[start..end]
                    .iter()
                    .any(|a| !matches!(a.content, Content::Char(_)))
            {
                continue;
            }
            let font = std::iter::once(atoms[start].font)
                .chain(0..self.fonts.len())
                .find(|&font| {
                    grapheme.chars().all(|c| {
                        control(c)
                            || matches!(c, '\u{200c}' | '\u{200d}')
                            || self.fonts[font].glyph_index(c as u32) != 0
                    })
                })
                .ok_or_else(|| format!("No supplied PDF font covers grapheme {grapheme:?}"))?;
            for atom in &mut atoms[start..end] {
                atom.font = font;
            }
        }
        let mut out = Vec::new();
        let mut start = 0;
        while start < atoms.len() {
            yield_now().await;
            let atom = &atoms[start];
            if !matches!(atom.content, Content::Char(_)) {
                out.push(atom.clone());
                start += 1;
                continue;
            }
            let mut end = start + 1;
            while end < atoms.len()
                && matches!(atoms[end].content, Content::Char(_))
                && atoms[end].font == atom.font
                && atoms[end].size == atom.size
                && atoms[end].style == atom.style
                && atoms[end].level == atom.level
            {
                end += 1;
            }
            let finish = offsets.get(end).copied().unwrap_or(text.len());
            let source = &text[offsets[start]..finish];
            let glyphs = shape(self.sources[atom.font], source, Some(atom.level)).await?;
            charge(
                &mut self.work,
                glyphs.len(),
                self.options.limits.layout_work,
                "layoutWork",
            )?;
            let mut clusters = BTreeMap::<usize, (usize, f64)>::new();
            for glyph in glyphs {
                let entry = clusters
                    .entry(glyph.cluster.start)
                    .or_insert((glyph.cluster.end, 0.));
                entry.1 += glyph.advance * atom.size;
            }
            for (begin, (end, width)) in clusters {
                let mut cluster = atom.clone();
                cluster.content = Content::Shaped(visible(&source[begin..end]));
                cluster.width = width;
                out.push(cluster);
            }
            start = end;
        }
        Ok(out)
    }
}

// Transparent direction scopes must not break heading/table keep groups.
pub(super) async fn blocks(blocks: &[Block], inherited: Direction) -> Vec<&Block> {
    let mut pending = vec![blocks.iter()];
    let mut out = Vec::new();
    while let Some(iter) = pending.last_mut() {
        yield_now().await;
        match iter.next() {
            Some(Block::Direction { direction, blocks }) if *direction == inherited => {
                pending.push(blocks.iter())
            }
            Some(block) => out.push(block),
            None => {
                pending.pop();
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glyphs_match_recorded_harfbuzz_shaping() {
        // HarfBuzz 15.0.0, bundled DejaVuSans.ttf, default features. Positions
        // are font units (2048/em). Includes contextual forms, a lam-alef
        // ligature, and a combining mark that cannot be precomposed.
        for (text, expected) in [
            (
                "سلام",
                vec![(1389, 1268, 0, 0), (5363, 1222, 0, 0), (5290, 1716, 0, 0)],
            ),
            ("a\u{0301}", vec![(163, 1255, 0, 0)]),
            ("x\u{0301}", vec![(91, 1212, 0, 0), (690, 0, -90, 0)]),
            (
                "שָׁלוֹם",
                vec![
                    (1331, 1359, 0, 0),
                    (1305, 0, 0, 0),
                    (1323, 558, 0, 0),
                    (1330, 1164, 0, 0),
                    (1304, 0, 0, 0),
                    (1313, 0, 0, 0),
                    (1343, 1451, 0, 0),
                ],
            ),
        ] {
            let glyphs = block_on(shape(FONT_DATA[8], text, None)).unwrap();
            let mut cursor = 0.;
            let actual: Vec<_> = glyphs
                .iter()
                .map(|g| {
                    let value = (
                        g.id,
                        (g.advance * 2048.).round() as i32,
                        ((g.x - cursor) * 2048.).round() as i32,
                        (g.y * 2048.).round() as i32,
                    );
                    cursor += g.advance;
                    value
                })
                .collect();
            assert_eq!(actual, expected, "{text}");
            let mut logical: Vec<_> = glyphs.iter().filter(|g| !g.source.is_empty()).collect();
            logical.sort_by_key(|g| g.cluster.start);
            assert_eq!(
                logical
                    .iter()
                    .map(|g| g.source.as_str())
                    .collect::<String>(),
                text
            );
        }
    }

    #[test]
    fn mixed_bidi_keeps_latin_and_numbers_in_reading_order() {
        let glyphs = block_on(shape(FONT_DATA[8], "ABC שלום 123", None)).unwrap();
        assert_eq!(
            glyphs.iter().map(|g| g.source.as_str()).collect::<String>(),
            "ABC 123 םולש"
        );
        assert!(glyphs.windows(2).all(|g| g[0].x <= g[1].x));
        let override_ = block_on(shape(FONT_DATA[8], "\u{202e}ABC 123\u{202c}", None)).unwrap();
        assert_eq!(
            override_
                .iter()
                .map(|g| g.source.as_str())
                .collect::<String>(),
            "321 CBA"
        );
    }
}

#[cfg(test)]
mod layout_tests {
    use super::*;
    use document_ast_rust::Paragraph;

    #[test]
    fn wrapped_lines_keep_clusters_logical_text_and_bounds() {
        let source = "مرحبا بالعالم שלום x\u{0301} سلام ".repeat(5);
        let doc = Document {
            title: String::new(),
            blocks: vec![Block::Paragraph(Paragraph {
                inlines: vec![Inline::Text {
                    text: source.clone(),
                    style: TextStyle::default(),
                }],
                ..Default::default()
            })],
        };
        let options = PdfOptions {
            page: PageBox {
                width: 160.,
                height: 500.,
                margin: 10.,
            },
            ..Default::default()
        };
        let layout = layout_document(&doc, &options).unwrap();
        let mut logical = Vec::new();
        for page in &layout.pages {
            for paint in &page.paints {
                if let Paint::TextSpan { text, paints, .. } = paint {
                    logical.extend(text.split_whitespace());
                    assert!(!text.starts_with('\u{0301}'));
                    for paint in vector::paints(paints) {
                        if let Paint::Text {
                            x,
                            size,
                            font,
                            text,
                            ..
                        } = paint
                        {
                            let glyphs =
                                block_on(shape(&layout.fonts[*font].bytes, text, None)).unwrap();
                            let width = glyphs.iter().map(|g| g.advance * size).sum::<f64>();
                            assert!(
                                *x >= options.page.margin
                                    && x + width <= page.width - options.page.margin + 0.01,
                                "{text} at {x} width {width}"
                            );
                        }
                    }
                }
            }
        }
        assert_eq!(logical, source.split_whitespace().collect::<Vec<_>>());
        assert!(logical.len() > 5);
        for limits in [
            PdfLimits {
                glyphs: 2,
                ..Default::default()
            },
            PdfLimits {
                layout_work: 2,
                ..Default::default()
            },
            PdfLimits {
                fonts: 0,
                ..Default::default()
            },
            PdfLimits {
                output_bytes: 100,
                ..Default::default()
            },
        ] {
            assert!(
                serialize_pdf(&layout, &limits)
                    .unwrap_err()
                    .starts_with("E_LIMIT:")
            );
        }
    }
}

#[cfg(test)]
mod paragraph_direction_tests {
    use super::*;
    use document_ast_rust::Paragraph;

    #[test]
    fn explicit_ltr_paragraphs_do_not_adopt_the_first_rtl_characters_direction() {
        let options = PdfOptions::default();
        let document = Document {
            title: String::new(),
            blocks: vec![Block::Direction {
                direction: Direction::Ltr,
                blocks: vec![Block::Paragraph(Paragraph {
                    inlines: vec![Inline::Text {
                        text: "שלום 123".into(),
                        style: TextStyle::default(),
                    }],
                    ..Default::default()
                })],
            }],
        };
        let layout = layout_document(&document, &options).unwrap();
        let left = vector::paints(&layout.pages[0].paints)
            .filter_map(|p| {
                if let Paint::Text { x, .. } = p {
                    Some(*x)
                } else {
                    None
                }
            })
            .reduce(f64::min)
            .unwrap();
        assert_eq!(left, options.page.margin);
    }
}
