// encoding_rs supplies the JIS table with Windows extensions. iconv SHIFT_JIS
// uses JIS X 0201/0208 instead: exclude extensions and restore JIS punctuation.
pub(super) fn decode(input: &[u8]) -> Result<(usize, u32), (usize, bool)> {
    let first = input[0];
    match first {
        0x5c => return Ok((1, 0xa5)),
        0x7e => return Ok((1, 0x203e)),
        0..=0x7f => return Ok((1, u32::from(first))),
        0xa1..=0xdf => return Ok((1, 0xff61 + u32::from(first - 0xa1))),
        0x81..=0x9f | 0xe0..=0xea => {}
        _ => return Err((1, false)),
    }
    if input.len() < 2 {
        return Err((0, true));
    }
    if first == 0x87 {
        return Err((1, false));
    }
    let mut units = [0u16; 2];
    let (result, _, written) = encoding_rs::SHIFT_JIS
        .new_decoder_without_bom_handling()
        .decode_to_utf16_without_replacement(&input[..2], &mut units, true);
    if result != encoding_rs::DecoderResult::InputEmpty || written != 1 {
        return Err((1, false));
    }
    let cp = match units[0] {
        0xff5e => 0x301c,
        0x2225 => 0x2016,
        0xff0d => 0x2212,
        0xffe0 => 0xa2,
        0xffe1 => 0xa3,
        0xffe2 => 0xac,
        unit => u32::from(unit),
    };
    Ok((2, cp))
}

pub(super) fn encode(cp: u32, out: &mut Vec<u8>) -> bool {
    let cp = match cp {
        0xe0000..=0xe007f => return true,
        0x80 | 0xff5e | 0x2225 | 0xff0d => return false,
        0x301c => 0xff5e,
        0x2016 => 0x2225,
        0x2212 => 0xff0d,
        0xa2 => 0xffe0,
        0xa3 => 0xffe1,
        0xac => 0xffe2,
        cp => cp,
    };
    let Some(ch) = char::from_u32(cp) else {
        return false;
    };
    let mut utf8 = [0u8; 4];
    let mut bytes = [0u8; 4];
    let (result, _, written) = encoding_rs::SHIFT_JIS
        .new_encoder()
        .encode_from_utf8_without_replacement(ch.encode_utf8(&mut utf8), &mut bytes, true);
    if result != encoding_rs::EncoderResult::InputEmpty
        || (written == 2 && (bytes[0] == 0x87 || bytes[0] >= 0xeb))
    {
        return false;
    }
    out.extend_from_slice(&bytes[..written]);
    true
}
