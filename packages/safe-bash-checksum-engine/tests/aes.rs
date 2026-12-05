use safe_bash_checksum_engine::{Aes, Digest};

#[test]
fn nist_fips_197_block_vectors() {
    let plaintext = hex("00112233445566778899aabbccddeeff");
    for (size, ciphertext) in [
        (16, "69c4e0d86a7b0430d8cdb78070b4c55a"),
        (24, "dda97ca4864cdfe06eaf70a0ec0d7191"),
        (32, "8ea2b7ca516745bfeafc49904b496089"),
    ] {
        let key: Vec<_> = (0..size).collect();
        let aes = Aes::new(&key).unwrap();
        let ciphertext = hex(ciphertext);
        assert_eq!(aes.encrypt_block(&plaintext), ciphertext);
        assert_eq!(aes.decrypt_block(&ciphertext), plaintext);
    }
}

#[test]
fn rejects_invalid_key_lengths() {
    for length in 0..=64 {
        assert_eq!(
            Aes::new(&vec![0; length]).is_some(),
            [16, 24, 32].contains(&length)
        );
    }
}

#[test]
fn nist_sp800_38a_ctr_vectors_and_chunk_chaining() {
    let plain = hex::<64>(
        "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710",
    );
    let iv = hex("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
    for (key, expected) in [
        (
            hex::<16>("2b7e151628aed2a6abf7158809cf4f3c").to_vec(),
            "874d6191b620e3261bef6864990db6ce9806f66b7970fdff8617187bb9fffdff5ae4df3edbd5d35e5b4f09020db03eab1e031dda2fbe03d1792170a0f3009cee",
        ),
        (
            hex::<24>("8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b").to_vec(),
            "1abc932417521ca24f2b0459fe7e6e0b090339ec0aa6faefd5ccc2c6f4ce8e941e36b26bd1ebc670d1bd1d665620abf74f78a7f6d29809585a97daec58c6b050",
        ),
        (
            hex::<32>("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4").to_vec(),
            "601ec313775789a5b7a7f504bbf3d228f443e3ca4d62b59aca84e990cacaf5c52b0930daa23de94ce87017ba2d84988ddfc9c58db67aada613c2dd08457941a6",
        ),
    ] {
        let aes = Aes::new(&key).unwrap();
        let expected = hex::<64>(expected);
        for length in [0, 1, 15, 16, 17, 63, 64] {
            for chunk_size in [16, 32, 64] {
                let mut bytes = plain[..length].to_vec();
                let mut counter = iv;
                for chunk in bytes.chunks_mut(chunk_size) {
                    aes.xor_ctr(chunk, &mut counter);
                }
                assert_eq!(bytes, expected[..length]);
                assert_eq!(u128::from_be_bytes(counter), u128::from_be_bytes(iv) + length.div_ceil(16) as u128);
                let mut decrypt_counter = iv;
                aes.xor_ctr(&mut bytes, &mut decrypt_counter);
                assert_eq!(bytes, plain[..length]);
            }
        }
    }
}

#[test]
fn ctr_wraps_and_discards_unused_tail_bytes_between_calls() {
    let aes = Aes::new(&[0; 16]).unwrap();
    let mut counter = [255; 16];
    let mut bytes = [0; 17];
    aes.xor_ctr(&mut bytes, &mut counter);
    assert_eq!(bytes[..16], aes.encrypt_block(&[255; 16]));
    assert_eq!(bytes[16], aes.encrypt_block(&[0; 16])[0]);
    assert_eq!(counter, 1u128.to_be_bytes());
    let mut next = [0; 1];
    aes.xor_ctr(&mut next, &mut counter);
    assert_eq!(next[0], aes.encrypt_block(&1u128.to_be_bytes())[0]);
    assert_eq!(counter, 2u128.to_be_bytes());
    aes.xor_ctr(&mut [], &mut counter);
    assert_eq!(counter, 2u128.to_be_bytes());
}

#[test]
fn zip_counter_matches_node_across_unaligned_chunks() {
    for line in include_str!("fixtures/aes-zip.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let size: u8 = fields[0].parse().unwrap();
        let position: u64 = fields[1].parse().unwrap();
        let aes = Aes::new(&(0..size).collect::<Vec<_>>()).unwrap();
        let plaintext: Vec<_> = (0..257).map(|i| (i * 197 + 11) as u8).collect();
        for chunk_size in [7, 65536] {
            let mut output = plaintext.clone();
            for (index, chunk) in output.chunks_mut(chunk_size).enumerate() {
                aes.xor_zip_ctr(chunk, position + (index * chunk_size) as u64);
            }
            let mut digest = Digest::checksum("sha256", 256).unwrap();
            digest.update(&output);
            let mut hash = [0; 32];
            digest.finish(&mut hash);
            let actual: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
            assert_eq!(actual, fields[2], "{line}, chunks {chunk_size}");
            aes.xor_zip_ctr(&mut output, position);
            assert_eq!(output, plaintext);
        }
    }
}

#[test]
fn nist_sp800_38a_cbc_vectors_and_chunk_chaining() {
    let plain = hex::<64>(
        "6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710",
    );
    let iv = hex("000102030405060708090a0b0c0d0e0f");
    for (key, expected) in [
        (
            hex::<16>("2b7e151628aed2a6abf7158809cf4f3c").to_vec(),
            "7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b273bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7",
        ),
        (
            hex::<24>("8e73b0f7da0e6452c810f32b809079e562f8ead2522c6b7b").to_vec(),
            "4f021db243bc633d7178183a9fa071e8b4d9ada9ad7dedf4e5e738763f69145a571b242012fb7ae07fa9baac3df102e008b0e27988598881d920a9e64f5615cd",
        ),
        (
            hex::<32>("603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4").to_vec(),
            "f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b",
        ),
    ] {
        let aes = Aes::new(&key).unwrap();
        let expected = hex::<64>(expected);
        for size in [16, 32, 64] {
            let mut bytes = plain;
            let mut chain = iv;
            for chunk in bytes.chunks_mut(size) {
                aes.encrypt_cbc(chunk, &mut chain);
            }
            assert_eq!(bytes, expected);
            assert_eq!(chain, expected[48..]);
            chain = iv;
            for chunk in bytes.chunks_mut(size) {
                aes.decrypt_cbc(chunk, &mut chain);
            }
            assert_eq!(bytes, plain);
            assert_eq!(chain, expected[48..]);
        }
    }
}

fn hex<const N: usize>(value: &str) -> [u8; N] {
    assert_eq!(value.len(), N * 2);
    std::array::from_fn(|index| u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).unwrap())
}
