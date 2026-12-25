//! Shared searchable text encoding and bounded serialization, without a shell dependency.
use crate::Recognition;
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use std::{collections::BTreeMap, fmt::Write};

pub(crate) struct PdfOutput {
    pub(crate) bytes: Vec<u8>,
    pub(crate) remaining: usize,
}

impl std::io::Write for PdfOutput {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > self.remaining {
            return Err(std::io::Error::other("PDF output byte limit exceeded"));
        }
        self.bytes.extend_from_slice(bytes);
        self.remaining -= bytes.len();
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn numeric_fallback(c: char) -> Option<char> {
    let zero = match c {
        '٠'..='٩' => '٠',
        '\u{10d30}'..='\u{10d39}' => '\u{10d30}',
        '\u{10d40}'..='\u{10d49}' => '\u{10d40}',
        '٫' => return Some('.'),
        '٬' => return Some(','),
        _ => return None,
    };
    char::from_u32(u32::from(c) - u32::from(zero) + u32::from('0'))
}

pub(crate) struct PdfFont {
    pub(crate) id: ObjectId,
    characters: BTreeMap<char, (u16, f64)>,
}
impl PdfFont {
    pub(crate) fn new(doc: &mut Document, text: &str) -> Result<Self, String> {
        let data = include_bytes!("../../pdf-ast-rust/src/fonts/DejaVuSans.ttf");
        let face = ttf_parser::Face::parse(data, 0).map_err(|e| e.to_string())?;
        let mut characters = BTreeMap::new();
        for c in text
            .chars()
            .chain(std::iter::once(' '))
            .chain(text.chars().filter_map(numeric_fallback))
        {
            characters.entry(c).or_insert((0, 0.));
        }
        if characters.len() >= u16::MAX as usize {
            return Err("PDF OCR character limit exceeded".into());
        }
        let mut gids = vec![0_u8, 0];
        let mut widths = Vec::<Object>::new();
        let mut mappings = Vec::new();
        for (i, (c, value)) in characters.iter_mut().enumerate() {
            let cid = (i + 1) as u16;
            let glyph = face.glyph_index(*c).unwrap_or(ttf_parser::GlyphId(0));
            let width = f64::from(face.glyph_hor_advance(glyph).unwrap_or(face.units_per_em()))
                * 1000.
                / f64::from(face.units_per_em());
            *value = (cid, width);
            gids.extend_from_slice(&glyph.0.to_be_bytes());
            widths.push((width as i64).into());
            let mut utf16 = [0; 2];
            let unicode = c
                .encode_utf16(&mut utf16)
                .iter()
                .map(|v| format!("{v:04X}"))
                .collect::<String>();
            mappings.push(format!("<{cid:04X}> <{unicode}>\n"));
        }
        let mut cmap = String::from(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /PoeOCR def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
        );
        for chunk in mappings.chunks(100) {
            writeln!(cmap, "{} beginbfchar", chunk.len()).unwrap();
            for row in chunk {
                cmap.push_str(row);
            }
            cmap.push_str("endbfchar\n");
        }
        cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
        let font_file = doc.add_object(Stream::new(
            dictionary! { "Length1" => data.len() as i64 },
            data.to_vec(),
        ));
        let unicode = doc.add_object(Stream::new(Dictionary::new(), cmap.into_bytes()));
        let gid_map = doc.add_object(Stream::new(Dictionary::new(), gids));
        let descriptor = doc.add_object(dictionary! { "Type" => "FontDescriptor", "FontName" => "DejaVuSans", "Flags" => 32, "FontBBox" => vec![(-1021).into(),(-463).into(),1793.into(),1232.into()], "ItalicAngle" => 0, "Ascent" => 928, "Descent" => -236, "CapHeight" => 729, "StemV" => 80, "FontFile2" => font_file });
        let cid_font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => "DejaVuSans", "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 }, "FontDescriptor" => descriptor, "CIDToGIDMap" => gid_map, "W" => vec![1.into(),Object::Array(widths)] });
        let id = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "DejaVuSans", "Encoding" => "Identity-H", "DescendantFonts" => vec![Object::Reference(cid_font)], "ToUnicode" => unicode });
        Ok(Self { id, characters })
    }

    pub(crate) fn overlay(
        &self,
        name: &str,
        result: &Recognition,
        rect: [f64; 4],
        rotation: i64,
        scale: f64,
    ) -> Result<Vec<u8>, String> {
        struct Word<'a> {
            line: [&'a str; 4],
            bounds: [f64; 4],
            text: &'a str,
        }
        let mut words = Vec::new();
        for row in result.tsv.lines().skip(1) {
            let fields: Vec<_> = row.splitn(12, '\t').collect();
            if fields.len() != 12 || fields[0] != "5" || fields[11].trim().is_empty() {
                continue;
            }
            let number = |i: usize| {
                fields[i]
                    .parse::<f64>()
                    .map_err(|_| "Invalid OCR word coordinates")
            };
            words.push(Word {
                line: [fields[1], fields[2], fields[3], fields[4]],
                bounds: [number(6)?, number(7)?, number(8)?, number(9)?],
                text: fields[11],
            });
        }
        let mut content = String::from("q\nBT\n3 Tr\n");
        for (index, line) in words.chunk_by_mut(|a, b| a.line == b.line).enumerate() {
            if index > 0 {
                content.push_str("ET\nBT\n");
            }
            // PDF text runs describe visual positions. Emitting logical RTL
            // word order makes readers split the line; emitting logical RTL
            // characters makes their bidi pass reverse the copied text.
            line.sort_by(|a, b| a.bounds[0].total_cmp(&b.bounds[0]));
            for word in line {
                let [left, top, width, height] = word.bounds;
                let size = height * scale;
                if size <= 0. || width <= 0. {
                    continue;
                }
                let mut advance = 0.;
                let bidi = unicode_bidi::ParagraphBidiInfo::new(word.text, None);
                let visual = bidi.reorder_line(0..word.text.len());
                for c in visual.chars() {
                    let (_, width) = self
                        .characters
                        .get(&c)
                        .ok_or("OCR text and layout disagree")?;
                    advance += width;
                }
                let dx = left * scale;
                let dy = (f64::from(result.height) - top - height) * scale;
                let (a, b, c, d, x, y) = match rotation {
                    90 => (0., 1., -1., 0., rect[2] - dy, rect[1] + dx),
                    180 => (-1., 0., 0., -1., rect[2] - dx, rect[3] - dy),
                    270 => (0., -1., 1., 0., rect[0] + dy, rect[3] - dx),
                    _ => (1., 0., 0., 1., rect[0] + dx, rect[1] + dy),
                };
                let stretch = width * scale * 100_000. / (advance * size);
                writeln!(
                    content,
                    "/{name} {size:.5} Tf\n{stretch:.5} Tz\n{a} {b} {c} {d} {x:.5} {y:.5} Tm"
                )
                .unwrap();
                // Absolute word positions preserve layout; a real space keeps simple
                // PDF text extractors from concatenating adjacent words.
                let mut encoded = String::new();
                for c in visual.chars().chain(std::iter::once(' ')) {
                    let (cid, width) = self.characters[&c];
                    if let Some(fallback) = numeric_fallback(c) {
                        if !encoded.is_empty() {
                            writeln!(content, "<{encoded}> Tj").unwrap();
                            encoded.clear();
                        }
                        // MuPDF versions through 1.28 infer RTL for Arabic
                        // numbers. ActualText on an LTR glyph preserves
                        // the number and its original advance in those readers.
                        // Readers without ActualText still recover the value
                        // using Western digits instead of placeholder zeroes.
                        let (fallback, fallback_width) = self.characters[&fallback];
                        let mut utf16 = [0; 2];
                        let actual = c
                            .encode_utf16(&mut utf16)
                            .iter()
                            .map(|v| format!("{v:04X}"))
                            .collect::<String>();
                        // Match the integer advances stored in the PDF font's W array.
                        let numeric_stretch = stretch * width.trunc() / fallback_width.trunc();
                        writeln!(content, "/Span << /ActualText <FEFF{actual}> >> BDC\n{numeric_stretch:.5} Tz\n<{fallback:04X}> Tj\nEMC\n{stretch:.5} Tz").unwrap();
                    } else {
                        write!(encoded, "{cid:04X}").unwrap();
                    }
                }
                if !encoded.is_empty() {
                    writeln!(content, "<{encoded}> Tj").unwrap();
                }
            }
        }
        content.push_str("ET\nQ\n");
        Ok(content.into_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arabic_overlay_uses_visual_order_without_reversing_latin_or_numbers() {
        // TSV words arrive in reading order. PDF readers recover that order
        // from glyphs laid out left to right, including across word boundaries.
        let words = [
            (1, 300, "فاتورة"),
            (1, 180, "تجريبية"),
            (2, 300, "شركة"),
            (2, 180, "النور"),
            (3, 300, "فاتورةAB-0007"),
            (3, 180, "٢٠٢٦/١٢/١٦"),
            (3, 60, "٣٥٫٠٠"),
            (4, 60, "ZX-0011"),
            (4, 180, "٠٠٧٣١"),
            (5, 300, "فاتورة٣٥٫٠٠"),
            (5, 180, "AB-٠٠٧٣١"),
        ];
        let expected = [
            (1, 180., "ةيبيرجت "),
            (1, 300., "ةروتاف "),
            (2, 180., "رونلا "),
            (2, 300., "ةكرش "),
            (3, 60., "٣٥٫٠٠ "),
            (3, 180., "٢٠٢٦/١٢/١٦ "),
            (3, 300., "AB-0007ةروتاف "),
            (4, 60., "ZX-0011 "),
            (4, 180., "٠٠٧٣١ "),
            (5, 180., "AB-٠٠٧٣١ "),
            (5, 300., "٣٥٫٠٠ةروتاف "),
        ];
        let result = Recognition {
            text: words
                .iter()
                .map(|(_, _, text)| *text)
                .collect::<Vec<_>>()
                .join(" "),
            tsv: format!(
                "header\n{}",
                words
                    .iter()
                    .enumerate()
                    .map(|(i, (line, left, text))| {
                        format!(
                            "5\t1\t1\t1\t{line}\t{i}\t{left}\t{}\t100\t20\t95\t{text}\n",
                            line * 40
                        )
                    })
                    .collect::<String>()
            ),
            hocr: String::new(),
            width: 600,
            height: 600,
            confidence: 95,
            artifacts: Vec::new(),
            diagnostics: String::new(),
        };
        let mut doc = Document::new();
        let font = PdfFont::new(&mut doc, &result.text).unwrap();
        for rotation in [0, 90, 180, 270] {
            let overlay = font
                .overlay("OCR", &result, [0., 0., 600., 600.], rotation, 1.)
                .unwrap();
            let operations = lopdf::content::Content::decode(&overlay)
                .unwrap()
                .operations;
            let mut text = Vec::<String>::new();
            let mut actual = None;
            let mut numbers = String::new();
            let mut fallback_numbers = String::new();
            for op in &operations {
                match op.operator.as_str() {
                    "Tm" => text.push(String::new()),
                    "BDC" => {
                        let bytes = op.operands[1]
                            .as_dict()
                            .unwrap()
                            .get(b"ActualText")
                            .unwrap()
                            .as_str()
                            .unwrap();
                        assert_eq!(&bytes[..2], &[0xfe, 0xff]);
                        let units: Vec<_> = bytes[2..]
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|b| u16::from_be_bytes(*b))
                            .collect();
                        let value = String::from_utf16(&units).unwrap();
                        numbers.push_str(&value);
                        actual = Some(value);
                    }
                    "EMC" => actual = None,
                    "Tj" => {
                        let decoded = op.operands[0]
                            .as_str()
                            .unwrap()
                            .as_chunks::<2>()
                            .0
                            .iter()
                            .map(|bytes| {
                                let cid = u16::from_be_bytes([bytes[0], bytes[1]]);
                                *font
                                    .characters
                                    .iter()
                                    .find(|(_, (id, _))| *id == cid)
                                    .unwrap()
                                    .0
                            })
                            .collect::<String>();
                        if actual.is_some() {
                            fallback_numbers.push_str(&decoded);
                        }
                        text.last_mut()
                            .unwrap()
                            .push_str(actual.as_deref().unwrap_or(&decoded));
                    }
                    _ => {}
                }
            }
            // Current MuPDF treats AN glyphs as RTL. Numeric replacements must
            // retain their logical text independently of that glyph heuristic.
            assert_eq!(numbers, "٣٥٫٠٠٢٠٢٦١٢١٦٠٠٧٣١٠٠٧٣١٣٥٫٠٠");
            assert_eq!(fallback_numbers, "35.0020261216007310073135.00");
            assert_eq!(
                text,
                expected.map(|(_, _, text)| text),
                "rotation {rotation}"
            );
            let positions: Vec<_> = operations
                .iter()
                .filter(|op| op.operator == "Tm")
                .map(|op| {
                    let x = f64::from(op.operands[4].as_float().unwrap());
                    let y = f64::from(op.operands[5].as_float().unwrap());
                    match rotation {
                        90 => (y, x),
                        180 => (600. - x, y),
                        270 => (600. - y, 600. - x),
                        _ => (x, 600. - y),
                    }
                })
                .collect();
            assert_eq!(
                positions,
                expected.map(|(line, left, _)| (left, f64::from(line * 40 + 20)))
            );
            assert!(
                operations
                    .iter()
                    .filter(|op| op.operator == "Tr")
                    .all(|op| op.operands[0].as_i64().unwrap() == 3)
            );
        }
    }

    #[test]
    fn unicode_text_and_rotated_word_positions_survive_pdf_encoding() {
        for rotation in [0, 90, 180, 270] {
            let mut doc = Document::with_version("1.7");
            let font = PdfFont::new(&mut doc, "中文 한국어").unwrap();
            let result = Recognition {
                text: "中文 한국어".into(),
                tsv: "header\n5\t1\t1\t1\t1\t1\t10\t20\t50\t10\t95\t中文\n5\t1\t1\t1\t1\t2\t70\t20\t50\t10\t95\t한국어\n".into(),
                hocr: String::new(),
                width: if rotation == 90 || rotation == 270 {110} else {600},
                height: if rotation == 90 || rotation == 270 {600} else {110},
                confidence: 95,
                artifacts: Vec::new(),
                diagnostics: String::new(),
            };
            let overlay = font
                .overlay("OCR", &result, [0., 0., 600., 110.], rotation, 1.)
                .unwrap();
            let operations = lopdf::content::Content::decode(&overlay).unwrap();
            let position = operations
                .operations
                .iter()
                .find(|op| op.operator == "Tm")
                .unwrap();
            let x = f64::from(position.operands[4].as_float().unwrap());
            let y = f64::from(position.operands[5].as_float().unwrap());
            // Invert each PDF page rotation to check the rendered word baseline.
            let device = match rotation {
                90 => [y, x],
                180 => [600. - x, y],
                270 => [110. - y, 600. - x],
                _ => [x, 110. - y],
            };
            assert_eq!(device, [10., 30.]);
            let pages = doc.new_object_id();
            let contents = doc.add_object(Stream::new(Dictionary::new(), overlay));
            let page = doc.add_object(dictionary! {"Type" => "Page", "Parent" => pages, "MediaBox" => vec![0.into(), 0.into(), 600.into(), 110.into()], "Contents" => contents, "Resources" => dictionary! {"Font" => dictionary! {"OCR" => font.id}}});
            doc.objects.insert(pages, dictionary! {"Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)]}.into());
            let catalog = doc.add_object(dictionary! {"Type" => "Catalog", "Pages" => pages});
            doc.trailer.set("Root", catalog);
            assert!(doc.extract_text(&[1]).unwrap().contains("中文 한국어"));
        }
    }
}
