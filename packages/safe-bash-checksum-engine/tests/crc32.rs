use safe_bash_checksum_engine::{Digest, crc32, crc32_be};

#[test]
fn crc32_matches_zlib_across_word_boundaries_and_unaligned_slices() {
    for line in include_str!("fixtures/crc32.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let fields: Vec<u32> = line
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let input: Vec<u8> = (0..fields[0]).map(|i| (i * 197 + 11) as u8).collect();
        for offset in 0..8 {
            let mut padded = vec![0; offset];
            padded.extend_from_slice(&input);
            assert_eq!(crc32(&padded[offset..], fields[1]), fields[2]);
        }
        for size in [1, 7, 8, 9, 4093] {
            let mut value = fields[1];
            for part in input.chunks(size) {
                value = crc32(part, value);
            }
            assert_eq!(value, fields[2]);
        }
    }
}

#[test]
fn non_reflected_crc_matches_mpeg2_and_seeded_zlib_vectors() {
    assert_eq!(crc32_be(b"123456789", u32::MAX), 0x0376_e6e7);
    assert_eq!(crc32_be(b"123456789", 0), 0x89a1_897f);
    for line in include_str!("fixtures/crc32-be.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let fields: Vec<u32> = line.split_whitespace().map(|s| s.parse().unwrap()).collect();
        let input: Vec<u8> = (0..fields[0]).map(|i| (i * 197 + 11) as u8).collect();
        assert_eq!(crc32_be(&input, fields[1]), fields[2]);
        let mut value = fields[1];
        for part in input.chunks(997) {
            value = crc32_be(part, value);
            assert_eq!(crc32_be(&[], value), value);
        }
        assert_eq!(value, fields[2]);
    }
}

#[test]
fn seeded_crc32_matches_zlib_and_resumes_from_completed_checksums() {
    for (seed, expected) in [
        (0, 0xcbf43926),
        (0x12345678, 0x01f4807b),
        (u32::MAX, 0xd202d277),
    ] {
        assert_eq!(crc32(b"123456789", seed), expected);
        assert_eq!(crc32(b"", seed), seed);
        for split in 0..=9 {
            assert_eq!(
                crc32(&b"123456789"[split..], crc32(&b"123456789"[..split], seed)),
                expected
            );
        }
    }
}

#[test]
fn crc32_agrees_with_streamed_checksum_command_vectors() {
    for line in include_str!("fixtures/numeric.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let fields: Vec<u32> = line
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let input: Vec<u8> = (0..fields[0]).map(|i| (i * 197 + 11) as u8).collect();
        assert_eq!(crc32(&input, 0), fields[2]);
        let mut digest = Digest::checksum("crc32b", 512).unwrap();
        for chunk in input.chunks(997) {
            digest.update(chunk);
        }
        let mut output = [0; 4];
        digest.finish(&mut output);
        assert_eq!(u32::from_be_bytes(output), fields[2]);
    }
}
