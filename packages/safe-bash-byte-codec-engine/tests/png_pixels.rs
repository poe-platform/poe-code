use safe_bash_byte_codec_engine::png::PixelDecoder;

#[test]
fn expands_all_png_sample_formats_and_full_precision_transparency_keys() {
    for line in include_str!("fixtures/png-pixels.txt").lines().filter(|line| !line.starts_with('#')) {
        let fields: Vec<_> = line.split_whitespace().collect();
        let hex = |s: &str| -> Vec<u8> {
            if s == "-" { return Vec::new(); }
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
        };
        let depth = fields[0].parse().unwrap();
        let color = fields[1].parse().unwrap();
        let width = fields[2].parse().unwrap();
        let row = hex(fields[3]);
        let palette = hex(fields[4]);
        let transparency = hex(fields[5]);
        let expected = hex(fields[6]);
        let decoder = PixelDecoder::new(depth, color, &palette, &transparency).unwrap();
        let actual: Vec<_> = (0..width).flat_map(|x| decoder.pixel(&row, x).unwrap().into_iter().flat_map(u16::to_be_bytes)).collect();
        assert_eq!(actual, expected, "{line}");
    }
}

#[test]
fn rejects_missing_palette_entries_truncated_rows_and_unsupported_formats() {
    let decoder = PixelDecoder::new(8, 3, &[1, 2, 3], &[]).unwrap();
    assert_eq!(decoder.pixel(&[1], 0), Err("PNG invalid colormap index"));
    assert_eq!(decoder.pixel(&[], 0), Err("Truncated PNG image data"));
    let decoder = PixelDecoder::new(16, 6, &[], &[]).unwrap();
    assert_eq!(decoder.pixel(&[1; 7], 0), Err("Truncated PNG image data"));
    for (depth, color) in [(0, 0), (3, 0), (16, 3), (4, 2), (8, 1), (8, 7)] {
        assert!(PixelDecoder::new(depth, color, &[], &[]).is_err());
    }
}
