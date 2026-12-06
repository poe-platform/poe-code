use terminal_png_rust::png;

#[test]
fn consuming_pixels_preserves_png_bytes_and_all_channels() {
    for (width, height) in [
        (1, 1),
        (1, 2),
        (2, 1),
        (1, 513),
        (513, 1),
        (3, 257),
        (257, 3),
        (31, 33),
        (256, 256),
        (1, 65535),
        (2, 65535),
        (65535, 1),
        (65535, 2),
    ] {
        for spare in [0, height as usize, width as usize * height as usize * 4] {
            let mut pixels = vec![0; width as usize * height as usize * 4];
            let mut seed = 12345u32;
            for byte in &mut pixels {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                *byte = seed as u8;
            }
            let expected = png::encode(width, height, &pixels).unwrap();
            let mut owned = pixels.clone();
            owned.reserve_exact(spare);
            let actual = png::encode_owned(width, height, owned).unwrap();
            assert_eq!(actual, expected, "{width}x{height}, spare {spare}");
            assert_eq!(actual.capacity(), actual.len());
            let decoded = png::decode(&actual, 8 * 1024 * 1024).unwrap();
            assert_eq!(decoded.pixels.as_flattened(), pixels);
        }
    }
}

#[test]
fn consuming_pixels_retains_dimension_and_length_validation() {
    for (width, height, length) in [
        (0, 1, 0),
        (1, 0, 0),
        (0, 0, 4),
        (u32::MAX, u32::MAX, 0),
        (8192, 4097, 0),
        (1, 1, 0),
        (1, 1, 3),
        (1, 1, 5),
        (3, 2, 23),
    ] {
        let pixels = vec![0; length];
        let expected = png::encode(width, height, &pixels).unwrap_err();
        assert_eq!(
            png::encode_owned(width, height, pixels).unwrap_err(),
            expected
        );
    }
}
