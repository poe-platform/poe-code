use document_ast_rust::cooperate::block_on;
use pdf_ast_rust::{FONT_DATA, PdfLimits, serialize_font_objects_async};
use std::collections::BTreeMap;

#[test]
fn embedded_font_objects_use_the_callers_numbers_and_unicode_map() {
    let glyphs = BTreeMap::from([('A', 1), ('Ω', 2)]);
    let (font, objects) = block_on(serialize_font_objects_async(
        "Body",
        FONT_DATA[0],
        &glyphs,
        17,
        &PdfLimits::default(),
    ))
    .unwrap();
    assert_eq!(objects.len(), 6);
    assert_eq!(font, 22);
    let root = String::from_utf8_lossy(&objects[5]);
    assert!(root.contains("/DescendantFonts [21 0 R] /ToUnicode 19 0 R"));
    let descriptor = String::from_utf8_lossy(&objects[1]);
    assert!(descriptor.contains("/FontFile2 17 0 R"));
    let cmap = String::from_utf8_lossy(&objects[2]);
    assert!(cmap.contains("<0001> <0041>"));
    assert!(cmap.contains("<0002> <03A9>"));
    let mut limits = PdfLimits {
        output_bytes: objects.iter().map(Vec::len).sum(),
        ..Default::default()
    };
    assert!(
        block_on(serialize_font_objects_async(
            "Body",
            FONT_DATA[0],
            &glyphs,
            17,
            &limits
        ))
        .is_ok()
    );
    limits.output_bytes -= 1;
    assert!(
        block_on(serialize_font_objects_async(
            "Body",
            FONT_DATA[0],
            &glyphs,
            17,
            &limits
        ))
        .is_err()
    );
}

#[test]
fn font_objects_reject_invalid_maps_missing_glyphs_and_resource_overruns() {
    for glyphs in [
        BTreeMap::new(),
        BTreeMap::from([('A', 0)]),
        BTreeMap::from([('A', 2)]),
        BTreeMap::from([('A', 1), ('B', 1)]),
        BTreeMap::from([('東', 1)]),
    ] {
        assert!(
            block_on(serialize_font_objects_async(
                "Body",
                FONT_DATA[0],
                &glyphs,
                1,
                &PdfLimits::default()
            ))
            .is_err()
        );
    }
    let glyphs = BTreeMap::from([('A', 1)]);
    for limits in [
        PdfLimits {
            font_bytes: FONT_DATA[0].len() - 1,
            ..Default::default()
        },
        PdfLimits {
            fonts: 0,
            ..Default::default()
        },
        PdfLimits {
            glyphs: 0,
            ..Default::default()
        },
        PdfLimits {
            objects: 5,
            ..Default::default()
        },
    ] {
        assert!(
            block_on(serialize_font_objects_async(
                "Body",
                FONT_DATA[0],
                &glyphs,
                1,
                &limits
            ))
            .is_err()
        );
    }
    for start in [0, usize::MAX] {
        assert!(
            block_on(serialize_font_objects_async(
                "Body",
                FONT_DATA[0],
                &glyphs,
                start,
                &PdfLimits::default()
            ))
            .is_err()
        );
    }
}

#[test]
fn serif_font_styles_select_the_matching_bundled_face() {
    for (bold, italic, name) in [
        (false, false, "DejaVuSerif"),
        (true, false, "DejaVuSerif-Bold"),
        (false, true, "DejaVuSerif-Italic"),
        (true, true, "DejaVuSerif-BoldItalic"),
    ] {
        let index = pdf_ast_rust::builtin_font("Times New Roman, serif", bold, italic).unwrap();
        assert_eq!(pdf_ast_rust::FONT_NAMES[index], name);
    }
}

#[test]
fn serif_document_options_keep_the_requested_family_and_style() {
    use document_ast_rust::{Block, Document, Inline, Paragraph, TextStyle};
    let document = Document {
        blocks: vec![Block::Paragraph(Paragraph {
            inlines: vec![Inline::Text {
                text: "Serif bold italic".into(),
                style: TextStyle {
                    bold: true,
                    italic: true,
                    ..Default::default()
                },
            }],
            ..Default::default()
        })],
        ..Default::default()
    };
    let options = pdf_ast_rust::PdfOptions {
        font_family: pdf_ast_rust::FontFamily::Serif,
        ..Default::default()
    };
    let layout = pdf_ast_rust::layout_document(&document, &options).unwrap();
    assert_eq!(layout.fonts.len(), 1);
    assert_eq!(layout.fonts[0].id, "DejaVuSerif-BoldItalic");
    assert!(!layout.fonts[0].synthetic);
}

#[test]
fn tiny_unicode_exports_embed_only_required_outlines() {
    for (index, text) in [(0, "Café"), (11, "東京")] {
        let glyphs: BTreeMap<_, _> = text
            .chars()
            .enumerate()
            .map(|(i, c)| (c, i as u16 + 1))
            .collect();
        let (_, objects) = block_on(serialize_font_objects_async(
            "Body",
            FONT_DATA[index],
            &glyphs,
            1,
            &PdfLimits::default(),
        ))
        .unwrap();
        let size: usize = objects.iter().map(Vec::len).sum();
        assert!(
            size < FONT_DATA[index].len() / 4,
            "font {index}: {size} from {}",
            FONT_DATA[index].len()
        );
    }
}

#[test]
fn every_bundled_face_keeps_selected_composite_outlines_and_advances() {
    use terminal_png_rust::font::{Font, subset_glyphs_async};
    for (index, bytes) in FONT_DATA.iter().enumerate() {
        let font = Font::new(bytes).unwrap();
        let glyphs: Vec<_> = "ÅéΩЖ東京あカ😀⚽⑪"
            .chars()
            .map(|c| font.glyph_index(c as u32))
            .filter(|&g| g != 0)
            .collect();
        assert!(!glyphs.is_empty(), "face {index}");
        let subset = block_on(subset_glyphs_async(bytes, &glyphs, bytes.len())).unwrap();
        let reduced = Font::from_glyphs(&subset).unwrap();
        for glyph in glyphs {
            assert_eq!(
                font.advance(glyph).unwrap(),
                reduced.advance(glyph).unwrap()
            );
            let points = |font: &Font<'_>| {
                font.outline(glyph)
                    .unwrap()
                    .into_iter()
                    .map(|c| c.into_iter().map(|p| (p.x, p.y, p.on)).collect::<Vec<_>>())
                    .collect::<Vec<_>>()
            };
            assert_eq!(
                points(&font),
                points(&reduced),
                "face {index}, glyph {glyph}"
            );
        }
    }
}
