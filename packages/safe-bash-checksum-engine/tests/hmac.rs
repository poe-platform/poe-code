use safe_bash_checksum_engine::{Digest, Hmac};

#[test]
fn hmac_matches_openssl_with_empty_long_and_block_boundary_keys() {
    for line in include_str!("fixtures/hmac.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let key: Vec<u8> = (0..fields[1].parse::<usize>().unwrap())
            .map(|i| (i * 17 + 3) as u8)
            .collect();
        let input: Vec<u8> = (0..fields[2].parse::<usize>().unwrap())
            .map(|i| (i * 197 + 11) as u8)
            .collect();
        for chunk_size in [7, 65536] {
            let mut hmac = Hmac::new(Digest::checksum(fields[0], 512).unwrap(), &key);
            hmac.update(&[]);
            for chunk in input.chunks(chunk_size) {
                hmac.update(chunk);
            }
            let mut output = vec![0; hmac.output_size()];
            hmac.clone().finish(&mut output);
            let actual: String = output.iter().map(|byte| format!("{byte:02x}")).collect();
            assert_eq!(actual, fields[3], "{} chunks {chunk_size}", fields[0]);
            let mut original = vec![0; output.len()];
            hmac.finish(&mut original);
            assert_eq!(original, output);
        }
    }
}
