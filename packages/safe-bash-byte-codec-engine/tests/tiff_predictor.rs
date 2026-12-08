use safe_bash_byte_codec_engine::pdf::unfilter_tiff;

#[test]
fn reconstructs_independent_tiff_predictor_rows() {
    for line in include_str!("fixtures/tiff-predictors.txt").lines().filter(|line| !line.starts_with('#')) {
        let fields: Vec<usize> = line.split_whitespace().map(|value| value.parse().unwrap()).collect();
        let [colors, bits, columns, checksum] = fields[..] else { panic!("Invalid fixture") };
        let count = colors * columns;
        let mut row: Vec<_> = (0..(count * bits).div_ceil(8)).map(|i| (i * 197 + 11) as u8).collect();
        unfilter_tiff(&mut row, bits, colors * bits, 0, count);
        assert_eq!(zlib_rs::crc32::crc32(0, &row), checksum as u32, "{line}");
    }
}

#[test]
fn reconstructs_suffixes_without_reprocessing_decoded_prefix() {
    let mut row = [0x25, 0x6a, 0xff, 0xff];
    unfilter_tiff(&mut row, 4, 4, 2, 3);
    assert_eq!(row, [0x25, 0x6a, 0x98, 0x70]);
}
