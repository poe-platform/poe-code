use safe_bash_byte_codec_engine::qoi::{Decoder, Encoder};

#[test]
fn decoder_matches_independent_pixels_across_opcode_and_output_boundaries() {
    for line in include_str!("fixtures/qoi-encode.txt").lines().filter(|line| !line.starts_with('#')) {
        let fields: Vec<_> = line.split_whitespace().collect();
        let hex = |s: &str| -> Vec<u8> {
            (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
        };
        let mut expected = hex(fields[1]);
        if fields[0] == "0" { for pixel in expected.as_chunks_mut::<4>().0 { pixel[3] = 255; } }
        let mut input = hex(fields[2]);
        input.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1, 99]);
        for window in [1, 2, 3, 7, 4096] {
            let mut decoder = Decoder::new((expected.len() / 4) as u64, fields[0] == "1");
            let mut at = 0;
            let mut actual = Vec::new();
            while !decoder.done() {
                let mut output = [[0; 4]; 7];
                let (read, written) = decoder.push(&input[at..(at + window).min(input.len())], &mut output).unwrap();
                assert!(read + written > 0);
                actual.extend_from_slice(output[..written].as_flattened());
                at += read;
            }
            decoder.finish().unwrap();
            assert_eq!(at, input.len() - 1);
            assert_eq!(actual, expected, "{line}, window={window}");
        }
    }
}

#[test]
fn decoder_preserves_internal_alpha_and_validates_runs_and_markers() {
    let mut decoder = Decoder::new(3, false);
    let mut output = [[0; 4]; 3];
    let input = [255, 18, 52, 86, 0, 254, 1, 2, 3, 20, 0, 0, 0, 0, 0, 0, 0, 1];
    assert_eq!(decoder.push(&input, &mut output), Ok((input.len(), 3)));
    assert_eq!(output, [[18, 52, 86, 255], [1, 2, 3, 255], [18, 52, 86, 255]]);
    assert!(decoder.done());
    for opcode in [192, 254, 255, 128] {
        let mut decoder = Decoder::new(2, true);
        decoder.push(&[opcode], &mut output).unwrap();
        assert!(decoder.finish().is_err());
    }
    assert_eq!(Decoder::new(1, true).push(&[193], &mut output), Err("Invalid QOI run"));
    assert_eq!(Decoder::new(1, true).push(&[192, 1], &mut output), Err("Invalid QOI end marker"));
}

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
