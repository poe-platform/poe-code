use git_rust::crypto::base64_encode;

#[test]
fn binary_and_utf8_encoding_keep_padding_and_no_line_breaks() {
    for (input, expected) in [
        (&b""[..], ""),
        (&b"a"[..], "YQ=="),
        (&b"ab"[..], "YWI="),
        (&b"abc"[..], "YWJj"),
        (&[0, 255, 128][..], "AP+A"),
        ("café".as_bytes(), "Y2Fmw6k="),
    ] {
        assert_eq!(base64_encode(input), expected);
    }
    assert_eq!(
        base64_encode(&[255, 0, 128].repeat(4097)),
        "/wCA".repeat(4097)
    );
}
