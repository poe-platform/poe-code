/// Adler-32 continuing from a completed checksum (one for the first chunk).
pub fn adler32(data: &[u8], previous: u32) -> u32 {
    let mut a = (previous & 0xffff) % 65521;
    let mut b = (previous >> 16) % 65521;
    // This bound keeps both accumulators within u32 even for all-255 input.
    for chunk in data.chunks(5552) {
        for &byte in chunk {
            a += u32::from(byte);
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    (b << 16) | a
}
