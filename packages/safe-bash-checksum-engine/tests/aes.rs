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

fn hex(value: &str) -> [u8; 16] {
    std::array::from_fn(|index| u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).unwrap())
}
