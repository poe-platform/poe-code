use safe_bash_checksum_engine::Digest;

#[test]
fn sysv_wraps_its_accumulator_like_coreutils() {
    let mut digest = Digest::checksum("sysv", 512).unwrap();
    for _ in 0..258 {
        digest.update(&[255; 65536]);
    }
    let mut output = [0; 4];
    digest.finish(&mut output);
    // GNU coreutils 9.4, 16,908,288 bytes of 0xff.
    assert_eq!(u32::from_be_bytes(output), 254);
}

#[test]
fn numeric_checksums_match_coreutils_and_zlib_across_chunk_boundaries() {
    for line in include_str!("fixtures/numeric.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let fields: Vec<u32> = line
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let input: Vec<u8> = (0..fields[0]).map(|i| (i * 197 + 11) as u8).collect();
        for (algorithm, expected) in ["crc", "crc32b", "bsd", "sysv"]
            .into_iter()
            .zip(&fields[1..])
        {
            for chunk_size in [1, 63, 64, 65, 65536] {
                let mut digest = Digest::checksum(algorithm, 512).expect(algorithm);
                assert_eq!(digest.output_size, 4);
                for chunk in input.chunks(chunk_size) {
                    digest.update(chunk);
                    digest.update(&[]);
                }
                let mut output = [0; 4];
                digest.finish(&mut output);
                assert_eq!(
                    u32::from_be_bytes(output),
                    *expected,
                    "{algorithm}, length {}, chunks {chunk_size}",
                    input.len()
                );
            }
        }
    }
}
