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
        [mut x, y, size]: [f64; 3],
        ops: &mut Vec<String>,
        work: &mut usize,
    ) -> Result<(), String> {
        if text.is_empty() || size == 0. {
            return Ok(());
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
        }
        x -= match attrs.get("text-anchor").map(String::as_str) {
            Some("middle") => width / 2.,
            Some("end") => width,
            _ => 0.,
        };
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
        Ok(())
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
