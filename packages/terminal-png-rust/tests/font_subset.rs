use mcp_protocol_rust::cooperate::block_on;
use terminal_png_rust::font::{Font, subset_glyphs_async};
const MONO: &[u8] = include_bytes!("../assets/jetbrains-mono-400-normal.ttf");
const UPSTREAM: &[u8] = include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf");

fn subset(data: &[u8], glyphs: &[u16], limit: usize) -> Result<Vec<u8>, &'static str> {
    block_on(subset_glyphs_async(data, glyphs, limit))
}
fn points(font: &Font<'_>, glyph: u16) -> Vec<Vec<(f64, f64, bool)>> {
    font.outline(glyph)
        .unwrap()
        .into_iter()
        .map(|c| c.into_iter().map(|p| (p.x, p.y, p.on)).collect())
        .collect()
}
fn table(data: &[u8], tag: &[u8]) -> (usize, usize) {
    let count = u16::from_be_bytes(data[4..6].try_into().unwrap()) as usize;
    let at = (0..count)
        .map(|i| 12 + i * 16)
        .find(|&i| &data[i..i + 4] == tag)
        .unwrap();
    (
        u32::from_be_bytes(data[at + 8..at + 12].try_into().unwrap()) as usize,
        u32::from_be_bytes(data[at + 12..at + 16].try_into().unwrap()) as usize,
    )
}
fn checksum(data: &[u8]) -> u32 {
    data.chunks(4).fold(0u32, |sum, c| {
        let mut b = [0; 4];
        b[..c.len()].copy_from_slice(c);
        sum.wrapping_add(u32::from_be_bytes(b))
    })
}

// Adapted from fontTools 4.61.1 test_retain_gids_ttf (MIT; fixture provenance below).
#[test]
fn upstream_retained_ids_keep_selected_outlines_and_empty_unused_glyphs() {
    let font = Font::new(UPSTREAM).unwrap();
    let (a, b) = (font.glyph_index('A' as u32), font.glyph_index('B' as u32));
    assert_eq!((a, b), (1, 2));
    assert_eq!(
        (font.advance(a).unwrap(), font.advance(b).unwrap()),
        (500, 400)
    );
    let bytes = subset(UPSTREAM, &[b], UPSTREAM.len()).unwrap();
    let reduced = Font::from_glyphs(&bytes).unwrap();
    assert!(reduced.outline(a).unwrap().is_empty());
    assert_eq!(reduced.advance(b).unwrap(), 400);
    assert_eq!(points(&reduced, b), points(&font, b));
}

#[test]
fn composites_notdef_and_spacing_survive_without_unused_outlines() {
    let font = Font::new(MONO).unwrap();
    let glyphs: Vec<_> = "éÅ Ω "
        .chars()
        .map(|c| font.glyph_index(c as u32))
        .collect();
    assert!(glyphs.iter().all(|&g| g != 0));
    let bytes = subset(MONO, &glyphs, MONO.len()).unwrap();
    assert!(
        bytes.len() < MONO.len() / 3,
        "{} of {}",
        bytes.len(),
        MONO.len()
    );
    let reduced = Font::from_glyphs(&bytes).unwrap();
    for glyph in std::iter::once(0).chain(glyphs.iter().copied()) {
        assert_eq!(points(&reduced, glyph), points(&font, glyph));
        assert_eq!(
            reduced.advance(glyph).unwrap(),
            font.advance(glyph).unwrap()
        );
    }
    assert!(
        reduced
            .outline(font.glyph_index('Z' as u32))
            .unwrap()
            .is_empty()
    );
    assert_eq!(checksum(&bytes), 0xb1b0afba);
    assert_eq!(subset(MONO, &glyphs, bytes.len()).unwrap(), bytes);
    assert!(subset(MONO, &glyphs, bytes.len() - 1).is_err());
}

#[test]
fn subsets_reject_invalid_ids_truncated_fonts_and_cyclic_components() {
    for len in [0, 4, 12, 80, MONO.len() / 2] {
        assert!(subset(&MONO[..len], &[1], MONO.len()).is_err());
    }
    assert!(subset(MONO, &[u16::MAX], MONO.len()).is_err());
    let font = Font::new(MONO).unwrap();
    let g = font.glyph_index('é' as u32);
    let mut data = MONO.to_vec();
    let (head, _) = table(&data, b"head");
    let (loca, _) = table(&data, b"loca");
    let (glyf, _) = table(&data, b"glyf");
    let offset = if data[head + 51] == 1 {
        u32::from_be_bytes(
            data[loca + g as usize * 4..loca + g as usize * 4 + 4]
                .try_into()
                .unwrap(),
        ) as usize
    } else {
        u16::from_be_bytes(
            data[loca + g as usize * 2..loca + g as usize * 2 + 2]
                .try_into()
                .unwrap(),
        ) as usize
            * 2
    };
    let at = glyf + offset;
    assert_eq!(&data[at..at + 2], &[255, 255]);
    data[at + 12..at + 14].copy_from_slice(&g.to_be_bytes());
    assert!(subset(&data, &[g], MONO.len()).is_err());
}

fn location(data: &[u8], glyph: usize) -> usize {
    let (head, _) = table(data, b"head");
    let (loca, _) = table(data, b"loca");
    if data[head + 51] == 1 {
        u32::from_be_bytes(
            data[loca + glyph * 4..loca + glyph * 4 + 4]
                .try_into()
                .unwrap(),
        ) as usize
    } else {
        usize::from(u16::from_be_bytes(
            data[loca + glyph * 2..loca + glyph * 2 + 2]
                .try_into()
                .unwrap(),
        )) * 2
    }
}
#[test]
fn cached_components_cannot_bypass_the_composite_depth_limit() {
    let (maxp, _) = table(MONO, b"maxp");
    let count = u16::from_be_bytes(MONO[maxp + 4..maxp + 6].try_into().unwrap()) as usize;
    let glyphs: Vec<_> = (1..count)
        .filter(|&g| location(MONO, g + 1) - location(MONO, g) >= 16)
        .take(36)
        .collect();
    assert_eq!(glyphs.len(), 36);
    let (glyf, _) = table(MONO, b"glyf");
    let mut data = MONO.to_vec();
    for pair in glyphs.windows(2) {
        let at = glyf + location(MONO, pair[0]);
        data[at..at + 2].copy_from_slice(&(-1i16).to_be_bytes());
        data[at + 10..at + 12].copy_from_slice(&2u16.to_be_bytes());
        data[at + 12..at + 14].copy_from_slice(&(pair[1] as u16).to_be_bytes());
        data[at + 14..at + 16].fill(0);
    }
    let reversed: Vec<_> = glyphs.iter().rev().map(|&g| g as u16).collect();
    assert!(subset(&data, &reversed, MONO.len()).is_err());
}

// The empty-glyf case from fontTools test_subset_empty_glyf must remain readable.
#[test]
fn empty_outlines_keep_valid_loca_and_table_checksums() {
    let mut data = MONO.to_vec();
    let (loca, len) = table(&data, b"loca");
    data[loca..loca + len].fill(0);
    let bytes = subset(&data, &[0, 1], MONO.len()).unwrap();
    assert_eq!(table(&bytes, b"glyf").1, 0);
    let font = Font::from_glyphs(&bytes).unwrap();
    assert!(font.outline(0).unwrap().is_empty());
    assert!(font.outline(1).unwrap().is_empty());
    assert_eq!(checksum(&bytes), 0xb1b0afba);
    let mut bytes = bytes;
    let (head, _) = table(&bytes, b"head");
    bytes[head + 8..head + 12].fill(0);
    for at in
        (12..12 + u16::from_be_bytes(bytes[4..6].try_into().unwrap()) as usize * 16).step_by(16)
    {
        let (offset, len) = table(&bytes, &bytes[at..at + 4]);
        assert_eq!(
            checksum(&bytes[offset..offset + len]),
            u32::from_be_bytes(bytes[at + 4..at + 8].try_into().unwrap())
        );
    }
}
