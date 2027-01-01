//! Bounded RFC 1950 framing over the shared first-party DEFLATE encoder.
pub(crate) fn encode(input: &[u8], max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    use safe_bash_byte_codec_engine::{Status, deflate::Encoder};
    if max_bytes < 6 {
        return Err("image output byte limit exceeded");
    }
    let mut output = vec![0x78, 0x9c];
    let mut encoder = Encoder::new(6);
    let mut offset = 0;
    let mut buffer = [0; 4096];
    let (mut a, mut b) = (1u32, 0u32);
    loop {
        let step = encoder.push(&input[offset..], &mut buffer, true);
        for block in input[offset..offset + step.read].chunks(5552) {
            for &byte in block {
                a += u32::from(byte);
                b += a;
            }
            a %= 65521;
            b %= 65521;
        }
        offset += step.read;
        if step.written > max_bytes - output.len() - 4 {
            return Err("image output byte limit exceeded");
        }
        output.extend_from_slice(&buffer[..step.written]);
        if step.status == Status::End {
            break;
        }
    }
    output.extend_from_slice(&((b << 16) | a).to_be_bytes());
    Ok(output)
}
