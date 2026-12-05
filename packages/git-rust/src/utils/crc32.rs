pub fn crc32(data: &[u8]) -> u32 {
    crc32_update(0, data)
}

pub fn crc32_update(crc: u32, data: &[u8]) -> u32 {
    safe_bash_checksum_engine::crc32(data, crc)
}

#[cfg(test)]
mod tests {
    use super::{crc32, crc32_update};

    #[test]
    fn matches_zlib_vectors_and_incremental_seeds() {
        // Independently generated with Python's zlib.crc32.
        for (length, expected, seeded) in [
            (0, 0, 0x1234_5678),
            (1, 0xb8b2_cf7f, 0xe67e_0227),
            (4096, 0xc240_1773, 0x1b34_eb1d),
            (65536, 0x1138_2463, 0x09c2_eef5),
            (65537, 0x6c18_c7b9, 0x756c_0b02),
        ] {
            let data: Vec<u8> = (0..length).map(|i| (i * 31 + 17) as u8).collect();
            assert_eq!(crc32(&data), expected);
            assert_eq!(crc32_update(0x1234_5678, &data), seeded);
            for split in [0, length / 2, length] {
                assert_eq!(crc32_update(crc32(&data[..split]), &data[split..]), expected);
            }
        }
    }
}
