use safe_bash_checksum_engine::BlowfishCfb;

fn hex(text: &str) -> Vec<u8> {
    text.as_bytes()
        .as_chunks::<2>().0.iter()
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

#[test]
fn independent_cfb_vectors_survive_fragmented_updates() {
    // PyCryptodome CFB8 and OpenSSL CFB64 controls from the ODF interop fixtures.
    let key = hex("04152637");
    let iv = hex("04213e5b7895b2cf").try_into().unwrap();
    let plaintext = hex("04234261809fbeddfc1b3a597897b6d5f4133251708faecdec0b2a496887a6c5e4");
    for (feedback, ciphertext) in [
        (
            1,
            "01d4c83ac98fc95d49383a924c9a5b0fad7808291b6e5320e05e298c0409351ec9",
        ),
        (
            8,
            "016a1b57e7dcaab3a07fc0eb21be35311658d02faa143b2e2650e44a923ed6882f",
        ),
    ] {
        let ciphertext = hex(ciphertext);
        for decrypt in [false, true] {
            for window in [1, 3, 7, 8, 17, 65536] {
                let mut cipher = BlowfishCfb::new(&key, &iv, feedback, decrypt).unwrap();
                let mut bytes = if decrypt {
                    ciphertext.clone()
                } else {
                    plaintext.clone()
                };
                for chunk in bytes.chunks_mut(window) {
                    cipher.transform(chunk);
                }
                assert_eq!(
                    bytes,
                    if decrypt { &plaintext } else { &ciphertext }.as_slice()
                );
            }
        }
    }
}

#[test]
fn validates_profiles_and_matches_the_zero_key_block_vector() {
    for length in [0, 3, 57] {
        assert!(BlowfishCfb::new(&vec![0; length], &[0; 8], 1, false).is_none());
    }
    for feedback in [0, 2, 7, 9] {
        assert!(BlowfishCfb::new(&[0; 8], &[0; 8], feedback, false).is_none());
    }
    let mut cipher = BlowfishCfb::new(&[0; 8], &[0; 8], 8, false).unwrap();
    let mut block = [0; 8];
    cipher.transform(&mut block);
    assert_eq!(block.as_slice(), hex("4ef997456198dd78"));
}
