use terminal_png_rust::inflate::{deflate_member, inflate_raw_bounded};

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
