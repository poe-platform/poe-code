use safe_bash_byte_codec_engine::Encoder;

fn encoded(bytes: &[u8], chunk: usize) -> Vec<u8> {
    let mut codec = Encoder::default();
    let mut out = Vec::new();
    for part in bytes.chunks(chunk) {
        codec.push(part, &mut out);
    }
    codec.finish(&mut out);
    out
}

#[test]
fn empty_stream_contains_clear_and_end_codes() {
    assert_eq!(encoded(&[], 1), [128, 64, 64]);
}

#[test]
fn native_end_code_vectors_cross_all_width_boundaries() {
    for (length, size, suffix) in [
        (254, 289, [241, 250, 128, 128]),
        (1528, 929, [225, 238, 64, 64]),
        (7152, 2337, [137, 248, 32, 32]),
    ] {
        let input: Vec<u8> = (0..length).map(|i| i as u8).collect();
        for chunk in [1, 7, 257, 65536] {
            let out = encoded(&input, chunk);
            assert_eq!(out.len(), size);
            assert_eq!(out[out.len() - 4..], suffix);
        }
    }
}

#[test]
fn dictionary_resets_and_partial_phrases_survive_input_boundaries() {
    let mut seed = 17u32;
    let input: Vec<u8> = (0..100_003)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 24) as u8
        })
        .collect();
    let expected = encoded(&input, input.len());
    for chunk in [1, 7, 257, 65535, 65536, 65537] {
        assert_eq!(encoded(&input, chunk), expected);
    }
}
