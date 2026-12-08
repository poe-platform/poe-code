use terminal_png_rust::font::Font;
const REGULAR: &[u8] = include_bytes!("../assets/jetbrains-mono-400-normal.ttf");
#[test]
fn true_type_metrics_cmap_outlines_and_composites() {
    let font = Font::new(REGULAR).unwrap();
    assert_eq!(font.units_per_em(), 1000);
    let a = font.glyph_index('A' as u32);
    assert_ne!(a, 0);
    assert_eq!(font.advance(a).unwrap(), 600);
    let outline = font.outline(a).unwrap();
    assert!(!outline.is_empty());
    assert!(
        outline
            .iter()
            .flatten()
            .all(|p| p.x.is_finite() && p.y.is_finite())
    );
    let composite = font.outline(font.glyph_index('é' as u32)).unwrap();
    assert!(composite.len() > font.outline(font.glyph_index('e' as u32)).unwrap().len());
    assert!(
        font.outline(font.glyph_index(' ' as u32))
            .unwrap()
            .is_empty()
    );
    assert_eq!(font.glyph_index(0x10ffff), 0);
}
#[test]
fn malformed_fonts_are_rejected_without_panics() {
    for len in 0..64 {
        assert!(Font::new(&REGULAR[..len]).is_err());
    }
    assert!(Font::new(&[0; 100]).is_err());
}

#[test]
fn cid_subsets_decode_glyphs_without_a_unicode_cmap() {
    let glyph = Font::new(REGULAR).unwrap().glyph_index('A' as u32);
    let mut subset = REGULAR.to_vec();
    let count = u16::from_be_bytes([subset[4], subset[5]]) as usize;
    let at = (0..count)
        .map(|i| 12 + i * 16)
        .find(|&i| &subset[i..i + 4] == b"cmap")
        .unwrap();
    subset[at..at + 4].copy_from_slice(b"none");
    assert!(Font::new(&subset).is_err());
    let font = Font::from_glyphs(&subset).unwrap();
    assert!(!font.outline(glyph).unwrap().is_empty());
    assert!(font.outline(u16::MAX).is_err());
}

#[test]
fn optional_decoration_metrics_preserve_font_units_and_ignore_missing_tables() {
    let font = Font::new(REGULAR).unwrap();
    assert_eq!(font.underline_metrics(), Some((-155, 50)));
    assert_eq!(font.strikeout_metrics(), Some((320, 50)));
    for tag in [b"post", b"OS/2"] {
        let mut data = REGULAR.to_vec();
        let count = u16::from_be_bytes([data[4], data[5]]) as usize;
        let at = (0..count)
            .map(|i| 12 + i * 16)
            .find(|&i| &data[i..i + 4] == tag)
            .unwrap();
        // Truncated optional metrics must not break ordinary glyph rendering.
        data[at + 12..at + 16].copy_from_slice(&4u32.to_be_bytes());
        let font = Font::new(&data).unwrap();
        assert!(
            if tag == b"post" {
                font.underline_metrics()
            } else {
                font.strikeout_metrics()
            }
            .is_none()
        );
        assert_eq!(font.advance(font.glyph_index('A' as u32)).unwrap(), 600);
        data[at..at + 4].copy_from_slice(b"none");
        let font = Font::new(&data).unwrap();
        assert!(
            if tag == b"post" {
                font.underline_metrics()
            } else {
                font.strikeout_metrics()
            }
            .is_none()
        );
    }
}

fn kern_table() -> Vec<u8> {
    let mut table = vec![0, 0, 0, 4];
    for (coverage, pairs) in [
        (1u16, vec![(1u16, 2u16, -80i16), (3, 4, -100), (5, 6, 20)]),
        (0, vec![(3, 4, -500)]),
        (9, vec![(3, 4, -40)]),
        (1, vec![(3, 4, -5)]),
    ] {
        for n in [
            0,
            (14 + pairs.len() * 6) as u16,
            coverage,
            pairs.len() as u16,
            0,
            0,
            0,
        ] {
            table.extend_from_slice(&n.to_be_bytes());
        }
        for (left, right, value) in pairs {
            table.extend_from_slice(&left.to_be_bytes());
            table.extend_from_slice(&right.to_be_bytes());
            table.extend_from_slice(&value.to_be_bytes());
        }
    }
    table
}
fn with_kern(table: &[u8]) -> Vec<u8> {
    let mut data = REGULAR.to_vec();
    let count = u16::from_be_bytes([data[4], data[5]]) as usize;
    let at = (0..count)
        .map(|i| 12 + i * 16)
        .find(|&i| &data[i..i + 4] == b"post")
        .unwrap();
    let offset = data.len() as u32;
    data[at..at + 4].copy_from_slice(b"kern");
    data[at + 8..at + 12].copy_from_slice(&offset.to_be_bytes());
    data[at + 12..at + 16].copy_from_slice(&(table.len() as u32).to_be_bytes());
    data.extend_from_slice(table);
    data
}

#[test]
fn horizontal_kern_pairs_add_override_and_ignore_vertical_tables() {
    let data = with_kern(&kern_table());
    let font = Font::new(&data).unwrap();
    assert_eq!(font.kerning(1, 2), Some(-80));
    assert_eq!(font.kerning(3, 4), Some(-45));
    assert_eq!(font.kerning(5, 6), Some(20));
    assert_eq!(font.kerning(2, 3), Some(0));
    assert_eq!(font.kerning(u16::MAX, 0), None);
}

#[test]
fn missing_and_truncated_optional_kern_tables_keep_glyph_metrics_usable() {
    assert_eq!(Font::new(REGULAR).unwrap().kerning(3, 4), None);
    let table = kern_table();
    for len in 0..table.len() {
        let data = with_kern(&table[..len]);
        let font = Font::new(&data).unwrap();
        assert_eq!(font.kerning(3, 4), None, "truncated at {len}");
        assert_eq!(font.advance(font.glyph_index('A' as u32)).unwrap(), 600);
    }
}

#[test]
fn apple_truetype_signature_preserves_glyph_outlines() {
    let regular = Font::new(REGULAR).unwrap();
    let glyph = regular.glyph_index('A' as u32);
    let mut apple = REGULAR.to_vec();
    apple[..4].copy_from_slice(b"true");
    let font = Font::new(&apple).unwrap();
    assert_eq!(font.glyph_index('A' as u32), glyph);
    assert_eq!(
        font.advance(glyph).unwrap(),
        regular.advance(glyph).unwrap()
    );
    let points = |font: &Font<'_>| {
        font.outline(glyph)
            .unwrap()
            .into_iter()
            .flatten()
            .map(|p| (p.x, p.y, p.on))
            .collect::<Vec<_>>()
    };
    assert_eq!(points(&font), points(&regular));
}
