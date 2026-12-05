const TABLE: [u32; 256] = {
    let mut table = [0; 256];
    let mut index = 0;
    while index < table.len() {
        let mut value = index as u32;
        let mut bit = 0;
        while bit < 8 {
            value = (value >> 1) ^ (0xedb8_8320 & 0u32.wrapping_sub(value & 1));
            bit += 1;
        }
        table[index] = value;
        index += 1;
    }
    table
};

/// IEEE CRC32, continuing from a completed CRC (zero for the first chunk).
pub fn crc32(bytes: &[u8], previous: u32) -> u32 {
    let mut value = !previous;
    for &byte in bytes {
        value = (value >> 8) ^ TABLE[((value ^ u32::from(byte)) & 255) as usize];
    }
    !value
}
