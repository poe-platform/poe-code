//! Invert a simple font's encoding while keeping its original PDF resource.
use super::{Objects, Value, pdf_string};
#[cfg(test)]
use crate::commands::archive::pdf_reader::Tokens;
#[path = "pdf_form_encodings.rs"]
mod encodings;

pub(super) struct FormFont {
    codes: [u32; 256],
    pub(super) ascent: f64,
    pub(super) descent: f64,
    pub(super) bbox_top: f64,
    pub(super) bbox_bottom: f64,
    by_character: [(u32, u8); 256],
}

pub(super) fn standard_name(name: &str) -> &str {
    match name {
        "Helv" => "Helvetica",
        "HeBo" => "Helvetica-Bold",
        "HeOb" => "Helvetica-Oblique",
        "HeBI" => "Helvetica-BoldOblique",
        "Cour" => "Courier",
        "CoBo" => "Courier-Bold",
        "CoOb" => "Courier-Oblique",
        "CoBI" => "Courier-BoldOblique",
        "TiRo" => "Times-Roman",
        "TiBo" => "Times-Bold",
        "TiIt" => "Times-Italic",
        "TiBI" => "Times-BoldItalic",
        "Symb" => "Symbol",
        "ZaDb" => "ZapfDingbats",
        other => other,
    }
}

fn glyph(name: &str) -> u32 {
    let name = name.split('.').next().unwrap_or(name);
    if let Ok(index) = encodings::GLYPHS.binary_search_by_key(&name, |&(name, _)| name) {
        return encodings::GLYPHS[index].1;
    }
    let hex = name
        .strip_prefix("uni")
        .filter(|s| s.len() == 4)
        .or_else(|| {
            name.strip_prefix('u')
                .filter(|s| (4..=6).contains(&s.len()))
        });
    hex.and_then(|s| u32::from_str_radix(s, 16).ok())
        .filter(|&n| char::from_u32(n).is_some())
        .unwrap_or(0)
}

impl FormFont {
    fn new(codes: [u32; 256], base: &str) -> Self {
        let mut by_character = std::array::from_fn(|code| (codes[code], code as u8));
        by_character.sort_unstable();
        let (ascent, descent) = match base {
            "Times-Roman" | "Times-Bold" | "Times-Italic" | "Times-BoldItalic" => (0.683, -0.217),
            "Courier" | "Courier-Bold" | "Courier-Oblique" | "Courier-BoldOblique" => {
                (0.629, -0.157)
            }
            "Symbol" => (0.693, -0.216),
            "ZapfDingbats" => (0.690, -0.143),
            _ => (0.718, -0.207),
        };
        // Vertical FontBBox coordinates from the standard fonts' Adobe AFMs.
        let (bbox_top, bbox_bottom) = match base {
            "Helvetica-Bold" | "Helvetica-BoldOblique" => (0.962, -0.228),
            "Times-Roman" => (0.898, -0.218),
            "Times-Bold" => (0.935, -0.218),
            "Times-Italic" => (0.883, -0.217),
            "Times-BoldItalic" => (0.921, -0.218),
            "Courier" | "Courier-Oblique" => (0.805, -0.250),
            "Courier-Bold" | "Courier-BoldOblique" => (0.801, -0.250),
            "Symbol" => (1.010, -0.293),
            "ZapfDingbats" => (0.820, -0.143),
            _ => (0.931, -0.225),
        };
        Self {
            codes,
            ascent,
            descent,
            bbox_top,
            bbox_bottom,
            by_character,
        }
    }

    pub(super) fn standard(font: &str) -> Self {
        let encoding = match font {
            "Symbol" => "SymbolSetEncoding",
            "ZapfDingbats" => "ZapfDingbatsEncoding",
            _ => "WinAnsiEncoding",
        };
        Self::new(
            encodings::ENCODINGS
                .iter()
                .find(|(name, _)| *name == encoding)
                .unwrap()
                .1,
            font,
        )
    }

    pub(super) fn widths(&self, base: &str, widths: [f64; 256]) -> [f64; 256] {
        let standard = Self::standard(base);
        self.codes.map(|point| {
            if point == 0 {
                return 0.;
            }
            standard
                .codes
                .iter()
                .position(|&n| n == point)
                .map_or(0., |i| widths[i])
        })
    }

    pub(super) fn read<'a>(objects: &mut Objects<'a>, font: &Value<'a>) -> Result<Self, String> {
        let font = objects.resolve(font).ok_or("Invalid form font resource")?;
        let subtype = font.get(b"Subtype").and_then(|v| objects.resolve(v));
        if !matches!(
            subtype.as_ref().and_then(Value::word),
            Some(b"/Type1" | b"/TrueType" | b"/MMType1")
        ) {
            return Err("Cannot encode form text with this font subtype".into());
        }
        let base_font = font.get(b"BaseFont").and_then(|v| objects.resolve(v));
        let base_font = base_font
            .as_ref()
            .and_then(Value::word)
            .and_then(|s| s.strip_prefix(b"/"))
            .map(pdf_string::name);
        let encoding = font.get(b"Encoding").and_then(|v| objects.resolve(v));
        let base = match &encoding {
            Some(Value::Dict(_)) => encoding
                .as_ref()
                .and_then(|v| v.get(b"BaseEncoding"))
                .and_then(|v| objects.resolve(v)),
            _ => encoding.clone(),
        };
        let encoding_name = if let Some(base) = &base {
            let name = base
                .word()
                .and_then(|s| s.strip_prefix(b"/"))
                .ok_or("Invalid form font encoding")?;
            pdf_string::name(name)
        } else {
            match base_font.as_deref() {
                Some("Symbol") => "SymbolSetEncoding",
                Some("ZapfDingbats") => "ZapfDingbatsEncoding",
                Some(
                    "Helvetica"
                    | "Helvetica-Bold"
                    | "Helvetica-Oblique"
                    | "Helvetica-BoldOblique"
                    | "Times-Roman"
                    | "Times-Bold"
                    | "Times-Italic"
                    | "Times-BoldItalic"
                    | "Courier"
                    | "Courier-Bold"
                    | "Courier-Oblique"
                    | "Courier-BoldOblique",
                ) => "StandardEncoding",
                _ => {
                    return Err(
                        "Cannot encode form text with an implicit embedded font encoding".into(),
                    );
                }
            }
            .into()
        };
        let mut codes = encodings::ENCODINGS
            .iter()
            .find(|(name, _)| *name == encoding_name)
            .ok_or_else(|| format!("Unsupported form font encoding: {encoding_name}"))?
            .1;
        if let Some(Value::Array(differences)) = encoding
            .as_ref()
            .and_then(|v| v.get(b"Differences"))
            .and_then(|v| objects.resolve(v))
        {
            let mut code = 0.;
            for entry in differences {
                let entry = objects
                    .resolve(&entry)
                    .ok_or("Invalid form font Differences")?;
                if let Some(n) = entry.number() {
                    code = n;
                } else if let Some(name) = entry.word().and_then(|s| s.strip_prefix(b"/")) {
                    if (0. ..=255.).contains(&code) && code.fract() == 0. {
                        codes[code as usize] = glyph(&pdf_string::name(name));
                    }
                    code += 1.;
                }
            }
        }
        let mut result = Self::new(codes, base_font.as_deref().unwrap_or(""));
        if let Some(descriptor) = font.get(b"FontDescriptor").and_then(|v| objects.resolve(v)) {
            if let Some(Value::Array(bbox)) =
                descriptor.get(b"FontBBox").and_then(|v| objects.resolve(v))
            {
                for (index, metric) in [(1, &mut result.bbox_bottom), (3, &mut result.bbox_top)] {
                    let value = bbox
                        .get(index)
                        .and_then(|v| objects.resolve(v))
                        .and_then(|v| v.number())
                        .filter(|n| n.is_finite())
                        .ok_or("Invalid form font bounding box")?;
                    *metric = value / 1000.;
                }
            }
            for (key, metric) in [
                (b"Ascent".as_slice(), &mut result.ascent),
                (b"Descent", &mut result.descent),
            ] {
                if let Some(value) = descriptor.get(key).and_then(|v| objects.resolve(v)) {
                    let value = value
                        .number()
                        .filter(|n| n.is_finite())
                        .ok_or("Invalid form font metric")?;
                    *metric = value / 1000.;
                }
            }
        }
        Ok(result)
    }

    pub(super) fn encode(&self, ch: char) -> Result<u8, String> {
        let index = self
            .by_character
            .partition_point(|&(point, _)| point < ch as u32);
        if ch != '\0'
            && let Some(&(point, code)) = self.by_character.get(index)
            && point == ch as u32
        {
            return Ok(code);
        }
        Err(format!("Form font cannot encode {ch:?}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn font(body: &[u8]) -> Result<FormFont, String> {
        let dict = super::super::Cursor(body)
            .value(0, &mut Tokens::new(4096), true)
            .unwrap();
        FormFont::read(&mut Objects::new(b"", &Default::default()), &dict)
    }

    #[test]
    fn symbol_uses_its_builtin_codes_and_rejects_latin_substitution() {
        let font = font(b"<< /Subtype /Type1 /BaseFont /Symbol >>").unwrap();
        assert_eq!(
            ['Α', 'Β', 'Γ', 'α', 'β', 'γ'].map(|ch| font.encode(ch).unwrap()),
            *b"ABGabg"
        );
        assert!(font.encode('A').is_err());
        assert!(font.encode('漢').is_err());
    }

    #[test]
    fn differences_replace_base_codes_and_support_named_unicode_glyphs() {
        let font = font(b"<< /Subtype /TrueType /BaseFont /Custom /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [40 /edieresis 128 /.notdef 235 /.notdef 240 /uni03A9 /u1F600] >> >>").unwrap();
        assert_eq!(font.encode('ë').unwrap(), 40);
        assert_eq!(font.encode('Ω').unwrap(), 240);
        assert_eq!(font.encode('😀').unwrap(), 241);
        assert!(font.encode('€').is_err());
        assert!(font.encode('\0').is_err());
    }

    #[test]
    fn unsupported_font_encodings_are_explicit_errors() {
        for body in [
            b"<< /Subtype /Type0 /BaseFont /Custom >>".as_slice(),
            b"<< /Subtype /Type3 /BaseFont /Custom >>",
            b"<< /Subtype /Type1 /BaseFont /Custom >>",
            b"<< /Subtype /Type1 /BaseFont /Helvetica /Encoding /Unknown >>",
        ] {
            assert!(font(body).is_err());
        }
    }

    #[test]
    fn standard_and_mac_roman_encodings_do_not_fall_back_to_win_ansi() {
        let standard = font(b"<< /Subtype /Type1 /BaseFont /Helvetica >>").unwrap();
        assert_eq!(standard.encode('’').unwrap(), 39);
        assert_eq!(standard.encode('\'').unwrap(), 169);
        assert!(standard.encode('ë').is_err());
        let mac = font(b"<< /Subtype /Type1 /BaseFont /Helvetica /Encoding /MacRomanEncoding >>")
            .unwrap();
        assert_eq!(mac.encode('ë').unwrap(), 145);
    }
    #[test]
    fn list_and_comb_appearances_use_the_selected_encoding() {
        use super::super::pdf_form_appearance::{appearance, font_widths};
        let choices = [("ΑΒΓ".into(), true)];
        let (_, list) = appearance(
            "",
            200.,
            70.,
            1.,
            "/Symb 16 Tf",
            0.,
            0,
            None,
            Some((&choices, None)),
            1024,
            |_, name| Ok((FormFont::standard(name), font_widths(name))),
        )
        .unwrap();
        assert!(list.contains("<414247> Tj"));
        let (_, comb) = appearance(
            "ΑΒΓ",
            200.,
            70.,
            1.,
            "/Symb 16 Tf",
            0.,
            1 << 24,
            Some(3.),
            None,
            1024,
            |_, name| Ok((FormFont::standard(name), font_widths(name))),
        )
        .unwrap();
        for value in ["(A) Tj", "(B) Tj", "(G) Tj"] {
            assert!(comb.contains(value));
        }
        assert!(
            appearance(
                &"Α".repeat(4096),
                200.,
                70.,
                1.,
                "/Symb 16 Tf",
                0.,
                0,
                None,
                None,
                64,
                |_, name| Ok((FormFont::standard(name), font_widths(name)))
            )
            .is_err()
        );
    }
}
