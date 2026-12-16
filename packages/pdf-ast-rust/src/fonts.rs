//! Shared embedded fonts for document and SVG PDF writers.
use super::*;

/// Select one of FONT_DATA's bundled faces from a CSS family list and style.
pub fn builtin_font(family: &str, bold: bool, italic: bool) -> Result<usize, String> {
    let style = usize::from(bold) + 2 * usize::from(italic);
    for name in family.split(',') {
        match name
            .trim()
            .trim_matches(['\'', '"'])
            .to_ascii_lowercase()
            .as_str()
        {
            "liberation sans" | "liberationsans" | "arial" | "helvetica" | "sans-serif" => {
                return Ok(style);
            }
            "jetbrains mono" | "jetbrainsmono" | "monospace" => return Ok(4 + style),
            "dejavu sans" | "dejavusans" => return Ok(8),
            "dejavu serif" | "dejavuserif" | "times" | "times-roman" | "times new roman"
            | "serif" => return Ok(if style == 0 { 10 } else { 11 + style }),
            _ => {}
        }
    }
    Err(format!("Unsupported PDF vector font family: {family}"))
}

/// Serialize one embedded font into a caller-owned PDF object graph.
/// CIDs must be distinct and contiguous, starting at one. Returned bodies start
/// at first_object; the returned ID selects the Type0 font resource. Limits
/// apply to this font bundle, so callers must charge aggregate document usage.
pub async fn serialize_font_objects_async(
    name: &str,
    bytes: &[u8],
    glyphs: &BTreeMap<char, u16>,
    first_object: usize,
    limits: &PdfLimits,
) -> Result<(usize, Vec<Vec<u8>>), String> {
    let count = glyphs.len();
    if count == 0
        || count > usize::from(u16::MAX)
        || first_object == 0
        || first_object.checked_add(5).is_none()
    {
        return Err("Invalid PDF font character map or object number".into());
    }
    charge(&mut 0, 1, limits.fonts, "fonts")?;
    charge(&mut 0, bytes.len(), limits.font_bytes, "fontBytes")?;
    charge(&mut 0, count, limits.glyphs, "glyphs")?;
    charge(&mut 0, 6, limits.objects, "objects")?;
    let mut seen = vec![false; count];
    let font = Font::new(bytes).map_err(str::to_owned)?;
    for (i, (&character, &cid)) in glyphs.iter().enumerate() {
        if i % 256 == 0 {
            yield_now().await;
        }
        let Some(slot) = usize::from(cid)
            .checked_sub(1)
            .and_then(|n| seen.get_mut(n))
        else {
            return Err("Invalid PDF font character map".into());
        };
        if std::mem::replace(slot, true) {
            return Err("Duplicate PDF font character ID".into());
        }
        admit_text_scalar(character)?;
        let glyph = font.glyph_index(character as u32);
        if glyph == 0 {
            return Err(format!(
                "PDF font {name} does not cover U+{:04X}",
                character as u32
            ));
        }
        if font.advance(glyph).map_err(str::to_owned)? == 0 {
            return Err(format!("Nonadvancing PDF glyph U+{:04X}", character as u32));
        }
    }
    let mut objects = Objects {
        bodies: Vec::new(),
        offset: first_object - 1,
    };
    let mapping = glyphs
        .iter()
        .map(|(&c, &cid)| (cid, (font.glyph_index(c as u32), c.to_string())))
        .collect();
    let id = font_object(&mut objects, &font, name, bytes, &mapping).await?;
    let mut size = 0;
    for body in &objects.bodies {
        charge(&mut size, body.len(), limits.output_bytes, "outputBytes")?;
    }
    Ok((id, objects.bodies))
}

pub(super) async fn font_object(
    objects: &mut Objects,
    font: &Font<'_>,
    name: &str,
    font_bytes: &[u8],
    glyphs: &BTreeMap<u16, (u16, String)>,
) -> Result<usize, String> {
    let selected: Vec<_> = glyphs.values().map(|(glyph, _)| *glyph).collect();
    let subset =
        terminal_png_rust::font::subset_glyphs_async(font_bytes, &selected, font_bytes.len())
            .await
            .map_err(str::to_owned)?;
    // PDF subset names have six uppercase letters followed by a plus sign.
    // Include the font program so distinct supplied faces get distinct tags.
    let mut hash = 0xcbf29ce484222325u64;
    for chunk in subset.chunks(4096) {
        yield_now().await;
        for byte in chunk {
            hash = (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3);
        }
    }
    let mut prefix = String::new();
    for _ in 0..6 {
        prefix.push(char::from(b'A' + (hash % 26) as u8));
        hash /= 26;
    }
    let name = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let name = format!("{prefix}+{name}");
    let font_bytes = subset.as_slice();
    let file = objects
        .stream(&format!("/Length1 {}", font_bytes.len()), font_bytes, true)
        .await;
    let scale = 1000. / f64::from(font.units_per_em());
    let bbox = font.bounding_box().map(|v| f64::from(v) * scale);
    let descriptor=objects.add(format!("<< /Type /FontDescriptor /FontName /{name} /Flags 32 /FontBBox [{} {} {} {}] /ItalicAngle 0 /Ascent {} /Descent {} /CapHeight {} /StemV 80 /FontFile2 {file} 0 R >>",bbox[0],bbox[1],bbox[2],bbox[3],f64::from(font.ascent())*scale,f64::from(font.descent())*scale,f64::from(font.ascent())*scale).into_bytes());

    let mut mapping = vec![0u8; (glyphs.len() + 1) * 2];
    let mut widths = BTreeMap::new();
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /PortableUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    for chunk in glyphs.iter().collect::<Vec<_>>().chunks(100) {
        yield_now().await;
        writeln!(cmap, "{} beginbfchar", chunk.len()).unwrap();
        for &(cid, (glyph, text)) in chunk {
            let glyph = *glyph;
            mapping[usize::from(*cid) * 2..usize::from(*cid) * 2 + 2]
                .copy_from_slice(&glyph.to_be_bytes());
            widths.insert(
                *cid,
                f64::from(font.advance(glyph).map_err(str::to_owned)?)
                    / f64::from(font.units_per_em())
                    * 1000.,
            );
            let encoded = text.encode_utf16();
            write!(cmap, "<{cid:04X}> <").unwrap();
            if text.is_empty() {
                cmap.push_str("200B");
            }
            for unit in encoded {
                write!(cmap, "{unit:04X}").unwrap();
            }
            cmap.push_str(">\n");
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    let to_unicode = objects.stream("", cmap.as_bytes(), false).await;
    let gid = objects.stream("", &mapping, true).await;
    let mut w = String::from("[1 [");
    for width in widths.values() {
        write!(w, "{width:.3} ").unwrap();
    }
    w.push_str("]]");
    let cidfont=objects.add(format!("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {descriptor} 0 R /CIDToGIDMap {gid} 0 R /DW 1000 /W {w} >>").into_bytes());
    Ok(objects.add(format!("<< /Type /Font /Subtype /Type0 /BaseFont /{name} /Encoding /Identity-H /DescendantFonts [{cidfont} 0 R] /ToUnicode {to_unicode} 0 R >>").into_bytes()))
}
