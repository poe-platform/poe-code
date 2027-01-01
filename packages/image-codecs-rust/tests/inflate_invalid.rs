use image_codecs_rust::inflate::{deflate_member,inflate_raw_bounded};

#[test]
fn rejects_incomplete_code_length_trees_even_when_the_payload_decodes() {
    // Three two-bit code-length symbols leave a missing fourth code. Both
    // Python zlib and zlib-rs reject this empty block as invalid code lengths.
    let compressed = [0x05, 0xc0, 0x01, 0x09, 0, 0, 0, 0, 0xa0, 0xfe, 0xad, 0x15];
    assert!(inflate_raw_bounded(&compressed, 0).is_err());
    assert!(deflate_member(&compressed, 0, None).is_err());
}

#[test]
fn rejects_a_missing_end_code_before_expanding_the_block() {
    // The literal tree contains A but no end-of-block symbol 256.
    let compressed = [
        0x05, 0xc0, 0x01, 0x04, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05,
    ];
    let mut output = Vec::new();
    assert!(deflate_member(&compressed, 1, Some(&mut output)).is_err());
    assert!(output.is_empty(), "expanded a block with an invalid tree");
}

#[test]
fn rejects_reserved_literal_code_counts_even_when_payload_uses_only_valid_symbols() {
    // Python zlib rejects both as "too many length or distance symbols".
    for encoded in [
        "f5c00104000000001000000000000000000100000000000000000000000000000000000000000000800000004001",
        "fdc00104000000001000000000000000000100000000000000000000000000000000000000000000800000008002",
    ] {
        let compressed: Vec<u8> = encoded
            .as_bytes()
            .as_chunks::<2>().0.iter()
            .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
            .collect();
        let decoded = inflate_raw_bounded(&compressed, 1);
        assert!(
            decoded.is_err(),
            "accepted reserved code count: {decoded:?}"
        );
        assert!(deflate_member(&compressed, 1, None).is_err());
    }
}

#[test]
fn rejects_oversubscribed_code_length_tree_even_when_payload_is_decodable() {
    // A dynamic block containing "A" with one-bit code-length symbols 0 and 1.
    let mut compressed = [
        0x05, 0xc0, 0x01, 0x04, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x05,
    ];
    assert_eq!(
        inflate_raw_bounded(&compressed, 1).unwrap(),
        (b"A".to_vec(), compressed.len())
    );
    assert_eq!(
        deflate_member(&compressed, 1, None).unwrap(),
        compressed.len()
    );
    // Giving symbol 2 another one-bit code overfills the tree without changing
    // any code the payload uses. zlib rejects this as "invalid code lengths set".
    compressed[7] |= 0x40;
    let decoded = inflate_raw_bounded(&compressed, 1);
    assert!(decoded.is_err(), "accepted malformed tree: {decoded:?}");
    assert!(deflate_member(&compressed, 1, None).is_err());
}
