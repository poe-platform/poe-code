use terminal_png_rust::{inflate::inflate_raw_bounded, png};

#[test]
fn compressed_output_does_not_reserve_beyond_its_worst_case_size() {
    for length in [
        0usize, 1, 2, 3, 7, 8, 9, 111, 112, 4095, 4096, 4097, 65536, 131073, 1049088,
    ] {
        for pattern in 0..4 {
            let mut seed = 12345u32;
            let input: Vec<u8> = (0..length)
                .map(|i| {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    match pattern {
                        0 => seed as u8,
                        1 => 42,
                        2 => 144 + (i % 112) as u8,
                        _ => 144 + (seed % 112) as u8,
                    }
                })
                .collect();
            let encoded = png::deflate(&input);
            let bound = zlib_rs::compress_bound(length);
            assert!(
                encoded.capacity() <= bound,
                "length={length} pattern={pattern}: {} bytes reserved {} (bound {bound})",
                encoded.len(),
                encoded.capacity()
            );
            let (decoded, used) = inflate_raw_bounded(&encoded[2..], length).unwrap();
            assert_eq!(decoded, input);
            assert_eq!(used + 6, encoded.len());
            assert_eq!(
                &encoded[encoded.len() - 4..],
                png::adler32(&input).to_be_bytes()
            );
        }
    }
}
