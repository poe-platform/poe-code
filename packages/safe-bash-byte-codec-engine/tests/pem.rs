use safe_bash_byte_codec_engine::pem;

#[test]
fn pem_boundaries_must_be_complete_and_match() {
    for input in [
        "-----BEGIN PRIVATE KEY-----\nAQID\n-----END CERTIFICATE-----",
        "-----BEGIN PRIVATE KEY\nAQID\n-----END PRIVATE KEY-----",
        "-----BEGIN PRIVATE KEY-----\nAQID\n-----END PRIVATE KEY",
        "-----BEGIN PRIVATE KEY-----\nAQ#D\n-----END PRIVATE KEY-----",
        "-----BEGIN PRIVATE KEY-----\nAQ==AQ==\n-----END PRIVATE KEY-----",
        "-----BEGIN PRIVATE KEY-----\nAQ=\n-----END PRIVATE KEY-----",
        "-----BEGIN PRIVATE KEY-----\nA\n-----END PRIVATE KEY-----",
    ] {
        assert!(pem::decode(input.as_bytes()).is_err(), "{input}");
    }
}

#[test]
fn pem_preserves_existing_base64_decoding_compatibility() {
    for (body, expected) in [
        ("AR==", &[1][..]),
        ("AQ", &[1][..]),
        ("_x", &[255][..]),
        ("__9=", &[255, 255][..]),
    ] {
        let input = format!("-----BEGIN DATA-----\n{body}\n-----END DATA-----");
        assert_eq!(pem::decode(input.as_bytes()).unwrap().1, expected);
    }
}

#[test]
fn pem_accepts_existing_whitespace_and_arbitrary_base64_wrapping() {
    for input in [
        "-----BEGIN PRIVATE KEY-----\nAQIDBAU=\n-----END PRIVATE KEY-----\n",
        " \n-----BEGIN PRIVATE KEY-----\r\nAQ\r\nIDB\r\nAU=\r\n-----END PRIVATE KEY-----\r\n\t",
        "-----BEGIN PRIVATE KEY-----\nA Q\tI D B A U=\n-----END PRIVATE KEY-----",
    ] {
        let (label, bytes) = pem::decode(input.as_bytes()).unwrap();
        assert_eq!(label, "PRIVATE KEY");
        assert_eq!(bytes, [1, 2, 3, 4, 5]);
    }
}
