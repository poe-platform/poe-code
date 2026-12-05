/// Non-reflected CRC-32 (0x04c11db7), continuing from the raw register without
/// a final XOR. MPEG-2 starts at u32::MAX; POSIX, Ogg and NUT start at zero.
pub fn crc32_be(bytes: &[u8], mut value: u32) -> u32 {
    const TABLE: [u32; 256] = {
        let mut table = [0; 256];
        let mut i = 0;
        while i < 256 {
            let mut r = (i as u32) << 24;
            let mut bit = 0;
            while bit < 8 {
                r = (r << 1) ^ (0x04c1_1db7 & 0u32.wrapping_sub(r >> 31));
                bit += 1;
            }
            table[i] = r;
            i += 1;
        }
        table
    };
    for &byte in bytes {
        value = (value << 8) ^ TABLE[((value >> 24) as u8 ^ byte) as usize];
    }
    value
}
