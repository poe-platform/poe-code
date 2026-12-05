use safe_bash_checksum_engine::Rc4;

#[test]
fn published_vectors_preserve_state_across_chunks() {
    for (key, plain, expected) in [
        (
            b"Key".as_slice(),
            b"Plaintext".as_slice(),
            "bbf316e8d940af0ad3",
        ),
        (b"Wiki", b"pedia", "1021bf0420"),
        (b"Secret", b"Attack at dawn", "45a01f645fc35b383552544b9bf5"),
    ] {
        for size in [1, 7, 65536] {
            let mut cipher = Rc4::new(key);
            let mut bytes = plain.to_vec();
            for chunk in bytes.chunks_mut(size) {
                cipher.transform(chunk);
            }
            assert_eq!(
                bytes.iter().map(|b| format!("{b:02x}")).collect::<String>(),
                expected
            );
            Rc4::new(key).transform(&mut bytes);
            assert_eq!(bytes, plain);
        }
    }
}

#[test]
fn rfc_6229_stream_offsets_match() {
    let mut bytes = [0; 272];
    let mut cipher = Rc4::new(&[1, 2, 3, 4, 5]);
    cipher.transform(&mut bytes);
    for (offset, expected) in [
        (0, "b2396305f03dc027ccc3524a0a1118a8"),
        (16, "6982944f18fc82d589c403a47a0d0919"),
        (240, "28cb1132c96ce286421dcaadb8b69eae"),
        (256, "1cfcf62b03eddb641d77dfcf7f8d8c93"),
    ] {
        assert_eq!(
            bytes[offset..offset + 16]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>(),
            expected
        );
    }
}
