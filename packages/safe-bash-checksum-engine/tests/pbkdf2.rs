use safe_bash_checksum_engine::{Digest, Hmac, pbkdf2_block};

#[test]
fn derivation_matches_node_crypto_with_streamed_salt_and_partial_blocks() {
    for line in include_str!("fixtures/pbkdf2.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let key: Vec<_> = (0..fields[1].parse::<usize>().unwrap())
            .map(|i| (i * 17 + 3) as u8)
            .collect();
        let salt: Vec<_> = (0..fields[2].parse::<usize>().unwrap())
            .map(|i| (i * 197 + 11) as u8)
            .collect();
        let prf = Hmac::new(Digest::checksum(fields[0], 512).unwrap(), &key);
        for size in [7, 65536] {
            let mut salted = prf.clone();
            for chunk in salt.chunks(size) {
                salted.update(chunk);
            }
            let mut output = vec![0; fields[5].parse().unwrap()];
            pbkdf2_block(
                &prf,
                &salted,
                fields[3].parse().unwrap(),
                fields[4].parse().unwrap(),
                &mut output,
            );
            let actual: String = output.iter().map(|byte| format!("{byte:02x}")).collect();
            assert_eq!(actual, fields[6], "{line}, salt chunks {size}");
        }
    }
}
