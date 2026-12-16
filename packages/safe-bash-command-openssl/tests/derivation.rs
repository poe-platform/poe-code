use safe_bash_command_openssl::evp_bytes_to_key;

#[test]
fn legacy_derivation_matches_openssl_sha256_key_and_iv_vectors() {
    // OpenSSL 3 enc -P -md sha256, AES-128-CBC and AES-256-CBC.
    for line in include_str!("evp-bytes-to-key.txt").lines() {
        let fields: Vec<_> = line.split_whitespace().collect();
        let decode = |hex: &str| -> Vec<u8> {
            if hex == "-" {
                return Vec::new();
            }
            (0..hex.len())
                .step_by(2)
                .map(|index| u8::from_str_radix(&hex[index..index + 2], 16).unwrap())
                .collect()
        };
        let password = decode(fields[0]);
        let salt = decode(fields[1]);
        let expected = decode(fields[2]);
        for length in [32, 48] {
            let mut output = vec![0; length];
            evp_bytes_to_key(&password, &salt, &mut output, "sha256").unwrap();
            assert_eq!(output, expected[..length]);
        }
    }
}
