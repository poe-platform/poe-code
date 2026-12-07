use safe_bash_byte_codec_engine::qoi::Encoder;

#[test]
fn encoder_matches_independent_opcodes_across_pixel_chunks() {
    for line in include_str!("fixtures/qoi-encode.txt").lines().filter(|line| !line.starts_with('#')) {
        let fields: Vec<_> = line.split_whitespace().collect();
        let hex = |s: &str| -> Vec<u8> {
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
        };
        let rgba = hex(fields[1]);
        let expected = hex(fields[2]);
        for window in [1, 2, 7, 62, 1024] {
            let mut encoder = Encoder::new(fields[0] == "1");
            let mut output = Vec::new();
            for pixels in rgba.as_chunks::<4>().0.chunks(window) {
                encoder.push(pixels, &mut output);
            }
            encoder.finish(&mut output);
            assert_eq!(output, expected, "{line}, window={window}");
        }
    }
}

#[test]
fn encoder_uses_indexes_across_large_inputs() {
    let pixels: Vec<_> = (0..17001).map(|i| if i % 2 == 0 { [128, 64, 32, 255] } else { [16, 240, 80, 255] }).collect();
    let mut encoder = Encoder::new(false);
    let mut output = Vec::new();
    for chunk in pixels.chunks(1024) { encoder.push(chunk, &mut output); }
    encoder.finish(&mut output);
    let mut expected = vec![254, 128, 64, 32, 254, 16, 240, 80];
    expected.extend((2..pixels.len()).map(|i| if i % 2 == 0 { 21 } else { 5 }));
    assert_eq!(output, expected);
}
