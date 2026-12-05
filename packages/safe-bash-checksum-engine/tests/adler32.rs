use safe_bash_checksum_engine::adler32;

#[test]
fn seeded_adler32_matches_zlib_across_reduction_and_transfer_boundaries() {
    assert_eq!(adler32(&vec![255; 5553], u32::MAX), 0xa8439c98);
    for line in include_str!("fixtures/adler32.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let fields: Vec<u32> = line
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let input: Vec<u8> = (0..fields[0]).map(|i| (i * 197 + 11) as u8).collect();
        assert_eq!(adler32(&input, fields[1]), fields[2]);
        for split in [0, input.len() / 2, input.len()] {
            assert_eq!(
                adler32(&input[split..], adler32(&input[..split], fields[1])),
                fields[2]
            );
        }
    }
}
