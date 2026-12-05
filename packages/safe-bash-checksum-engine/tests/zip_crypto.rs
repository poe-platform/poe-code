use safe_bash_checksum_engine::ZipCrypto;

#[test]
fn native_zip_vectors_preserve_state_across_password_and_payload_chunks() {
    for line in include_str!("fixtures/zip-crypto.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<Vec<u8>> = line
            .split_whitespace()
            .map(|value| {
                (0..value.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&value[i..i + 2], 16).unwrap())
                    .collect()
            })
            .collect();
        for decode in [false, true] {
            for chunk_size in [1, 7, 65536] {
                let mut cipher = ZipCrypto::new(&[]);
                for chunk in fields[0].chunks(chunk_size) {
                    cipher.update_key(chunk);
                }
                let mut bytes = fields[if decode { 2 } else { 1 }].clone();
                for chunk in bytes.chunks_mut(chunk_size) {
                    cipher.transform(chunk, decode);
                }
                assert_eq!(bytes, fields[if decode { 1 } else { 2 }]);
            }
        }
    }
}
