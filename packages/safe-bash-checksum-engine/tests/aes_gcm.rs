use safe_bash_checksum_engine::Aes;

fn hex<const N: usize>(value: &str) -> [u8; N] {
    assert_eq!(value.len(), N * 2);
    std::array::from_fn(|i| u8::from_str_radix(&value[i * 2..i * 2 + 2], 16).unwrap())
}

#[test]
fn nist_gcm_empty_and_single_block() {
    let aes = Aes::new(&[0; 16]).unwrap();
    assert_eq!(
        aes.encrypt_gcm(&mut [], &[0; 12]),
        hex("58e2fccefa7e3061367f1d57a4e7455a")
    );
    let mut message = [0; 16];
    let tag = aes.encrypt_gcm(&mut message, &[0; 12]);
    assert_eq!(message, hex("0388dace60b6a392f328c2b971b2fe78"));
    assert_eq!(tag, hex("ab6e47d42cec13bdf53a67b21257bddf"));
    assert!(aes.decrypt_gcm(&mut message, &[0; 12], &tag));
    assert_eq!(message, [0; 16]);
}

#[test]
fn failed_gcm_authentication_preserves_ciphertext() {
    let aes = Aes::new(&[0; 16]).unwrap();
    let ciphertext = hex::<16>("0388dace60b6a392f328c2b971b2fe78");
    let tag = hex::<16>("ab6e47d42cec13bdf53a67b21257bddf");
    for offset in 0..16 {
        let mut wrong_tag = tag;
        wrong_tag[offset] ^= 1;
        let mut bytes = ciphertext;
        assert!(!aes.decrypt_gcm(&mut bytes, &[0; 12], &wrong_tag));
        assert_eq!(bytes, ciphertext);
    }
    for offset in 0..12 {
        let mut nonce = [0; 12];
        nonce[offset] = 1;
        let mut bytes = ciphertext;
        assert!(!aes.decrypt_gcm(&mut bytes, &nonce, &tag));
        assert_eq!(bytes, ciphertext);
    }
}

#[test]
fn authentication_is_independent_of_chunk_boundaries() {
    let aes = Aes::new(&[7; 32]).unwrap();
    let nonce = [11; 12];
    let mut bytes: Vec<u8> = (0..65537).map(|i| i as u8).collect();
    let tag = aes.encrypt_gcm(&mut bytes, &nonce);
    for size in [1, 7, 16, 17, 65520, 65536] {
        let mut authentication = aes.gcm_authentication(&nonce);
        for part in bytes.chunks(size) {
            assert!(authentication.update(part));
            assert!(authentication.update(&[]));
        }
        assert_eq!(authentication.tag(), tag);
        assert!(authentication.verify(&tag));
        let mut wrong = tag;
        wrong[0] ^= 1;
        assert!(!authentication.verify(&wrong));
    }
}
