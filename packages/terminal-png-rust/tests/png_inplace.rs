use terminal_png_rust::png;

#[test]
fn owned_compression_preserves_the_borrowed_deflate_stream() {
    for (width, height) in [
        (1, 1),
        (1, 2),
        (2, 1),
        (1, 8193),
        (1023, 3),
        (1024, 3),
        (1025, 3),
        (16383, 2),
        (16384, 2),
        (16385, 2),
        (512, 512),
        (2048, 2048),
    ] {
        // Large translucent noise exercises repeated gap growth.
        for pattern in if width == 2048 { 2..3 } else { 0..5 } {
            let mut seed = 12345u32;
            let pixels: Vec<u8> = (0..width as usize * height as usize * 4)
                .map(|i| {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    match pattern {
                        0 => 0,
                        1 => {
                            if i % 4 == 3 {
                                255
                            } else {
                                seed as u8
                            }
                        }
                        3 if i < width as usize * height as usize * 2 => 0,
                        4 if i >= width as usize * height as usize * 2 => 0,
                        _ => seed as u8,
                    }
                })
                .collect();
            let row = width as usize * 4;
            let mut scanlines = Vec::new();
            for (y, bytes) in pixels.chunks_exact(row).enumerate() {
                scanlines.push(if y == 0 { 0 } else { 2 });
                for (x, byte) in bytes.iter().enumerate() {
                    scanlines.push(if y == 0 {
                        *byte
                    } else {
                        byte.wrapping_sub(pixels[(y - 1) * row + x])
                    });
                }
            }
            let expected = png::deflate(&scanlines);
            let actual = png::encode_owned(width, height, pixels.clone()).unwrap();
            assert_eq!(
                &actual[41..actual.len() - 16],
                expected,
                "{width}x{height} pattern {pattern}"
            );
            assert_eq!(
                png::decode(&actual, 256 << 20)
                    .unwrap()
                    .pixels
                    .as_flattened(),
                pixels
            );
        }
    }
}
