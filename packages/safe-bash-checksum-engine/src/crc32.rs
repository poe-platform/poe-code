static TABLE: [[u32; 256]; 8] = {
    let mut table = [[0; 256]; 8];
    let mut index = 0;
    while index < 256 {
        let mut value = index as u32;
        let mut bit = 0;
        while bit < 8 {
            value = (value >> 1) ^ (0xedb8_8320 & 0u32.wrapping_sub(value & 1));
            bit += 1;
        }
        table[0][index] = value;
        index += 1;
    }
    let mut row = 1;
    while row < 8 {
        index = 0;
        while index < 256 {
            let value = table[row - 1][index];
            table[row][index] = (value >> 8) ^ table[0][(value & 255) as usize];
            index += 1;
        }
        row += 1;
    }
    table
};

// Process eight bytes per table lookup chain, retaining byte tails for small inputs.
/// IEEE CRC32, continuing from a completed CRC (zero for the first chunk).
pub fn crc32(bytes: &[u8], previous: u32) -> u32 {
    let mut value = !previous;
    let mut chunks = bytes.chunks_exact(8);
    for chunk in &mut chunks {
        let first = u32::from_le_bytes(chunk[..4].try_into().unwrap()) ^ value;
        value = TABLE[7][(first & 255) as usize]
            ^ TABLE[6][((first >> 8) & 255) as usize]
            ^ TABLE[5][((first >> 16) & 255) as usize]
            ^ TABLE[4][(first >> 24) as usize]
            ^ TABLE[3][usize::from(chunk[4])]
            ^ TABLE[2][usize::from(chunk[5])]
            ^ TABLE[1][usize::from(chunk[6])]
            ^ TABLE[0][usize::from(chunk[7])];
    }
    for &byte in chunks.remainder() {
        value = (value >> 8) ^ TABLE[0][((value ^ u32::from(byte)) & 255) as usize];
    }
    !value
}
