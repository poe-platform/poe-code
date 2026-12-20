use super::macintosh_byte_cmap;

fn font(table: &[u8]) -> Vec<u8> {
    let mut bytes = vec![0; 40];
    bytes[4..6].copy_from_slice(&1u16.to_be_bytes());
    bytes[12..16].copy_from_slice(b"cmap");
    bytes[20..24].copy_from_slice(&28u32.to_be_bytes());
    bytes[24..28].copy_from_slice(&((12 + table.len()) as u32).to_be_bytes());
    bytes[30..32].copy_from_slice(&1u16.to_be_bytes());
    bytes[32..34].copy_from_slice(&1u16.to_be_bytes());
    bytes[36..40].copy_from_slice(&12u32.to_be_bytes());
    bytes.extend_from_slice(table);
    bytes
}

#[test]
fn macintosh_byte_cmap_preserves_format_zero() {
    let mut table = vec![0; 262];
    table[2..4].copy_from_slice(&262u16.to_be_bytes());
    table[6 + 222] = 17;
    let glyphs = macintosh_byte_cmap(&font(&table)).unwrap();
    assert_eq!(glyphs.len(), 256);
    assert_eq!(glyphs[222], 17);
    assert_eq!(glyphs[221], 0);
}

#[test]
fn macintosh_byte_cmap_reads_trimmed_format_six_without_truncating_glyph_ids() {
    // Two entries beginning at MacRoman's fi byte (0xde).
    let bytes = font(&[0, 6, 0, 14, 0, 0, 0, 222, 0, 2, 1, 2, 3, 4]);
    let glyphs = macintosh_byte_cmap(&bytes).unwrap();
    assert_eq!(glyphs.len(), 256);
    assert_eq!(&glyphs[221..225], &[0, 258, 772, 0]);
}

#[test]
fn macintosh_byte_cmap_rejects_truncated_and_invalid_format_six() {
    let bytes = font(&[0, 6, 0, 14, 0, 0, 0, 222, 0, 2, 1, 2, 3, 4]);
    for end in 0..bytes.len() {
        assert!(macintosh_byte_cmap(&bytes[..end]).is_none(), "length {end}");
    }
    for (at, value) in [(40, 4), (42, 10), (46, 65535), (48, 3)] {
        let mut invalid = bytes.clone();
        invalid[at..at + 2].copy_from_slice(&(value as u16).to_be_bytes());
        assert!(macintosh_byte_cmap(&invalid).is_none(), "offset {at}");
    }
}
