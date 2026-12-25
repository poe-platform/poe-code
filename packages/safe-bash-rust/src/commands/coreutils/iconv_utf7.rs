const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[derive(Default)]
pub(super) struct Utf7 {
    shifted: bool,
    bits: u32,
    carry: u32,
    high: u32,
}

impl Utf7 {
    // Shift bytes consume input without necessarily producing a Unicode scalar.
    pub(super) fn decode(
        &mut self,
        input: &[u8],
        offset: usize,
    ) -> Result<(usize, Option<u32>), (usize, bool)> {
        let first = input[offset];
        if self.shifted {
            let digit = match first {
                b'A'..=b'Z' => Some(first - b'A'),
                b'a'..=b'z' => Some(first - b'a' + 26),
                b'0'..=b'9' => Some(first - b'0' + 52),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            };
            if let Some(digit) = digit {
                self.carry = (self.carry << 6) | u32::from(digit);
                self.bits += 6;
                if self.bits < 16 {
                    return Ok((1, None));
                }
                self.bits -= 16;
                let word = self.carry >> self.bits;
                self.carry &= (1 << self.bits) - 1;
                if self.high != 0 {
                    let high = std::mem::take(&mut self.high);
                    return if (0xdc00..=0xdfff).contains(&word) {
                        Ok((1, Some(0x10000 + ((high - 0xd800) << 10) + word - 0xdc00)))
                    } else {
                        Err((1, false))
                    };
                }
                if (0xd800..=0xdbff).contains(&word) {
                    self.high = word;
                    return Ok((1, None));
                }
                return if (0xdc00..=0xdfff).contains(&word) {
                    Err((1, false))
                } else {
                    Ok((1, Some(word)))
                };
            }
            self.shifted = false;
            if self.bits >= 6 || self.carry != 0 || self.high != 0 {
                return Err((1, false));
            }
            if first == b'-' {
                return Ok((1, None));
            }
            // A non-base64 byte also ends a shift, then decodes directly below.
        }
        if first == b'+' {
            if offset + 1 == input.len() {
                return Err((0, true));
            }
            if input[offset + 1] == b'-' {
                return Ok((2, Some(u32::from(b'+'))));
            }
            self.shifted = true;
            self.bits = 0;
            self.carry = 0;
            self.high = 0;
            return Ok((1, None));
        }
        if ((0x20..=0x7d).contains(&first) && first != b'\\')
            || matches!(first, b'\t' | b'\n' | b'\r')
        {
            Ok((1, Some(u32::from(first))))
        } else {
            Err((1, false))
        }
    }

    pub(super) fn encode(&mut self, cp: u32, out: &mut Vec<u8>) {
        if matches!(cp, 0x41..=0x5a | 0x61..=0x7a | 0x30..=0x39
            | 0x27..=0x29 | 0x2c..=0x2f | 0x3a | 0x3f | 0x20 | 9 | 10 | 13)
        {
            self.finish(Some(cp as u8), out);
            out.push(cp as u8);
            return;
        }
        if cp == u32::from(b'+') && !self.shifted {
            out.extend_from_slice(b"+-");
            return;
        }
        if !self.shifted {
            self.shifted = true;
            out.push(b'+');
        }
        let mut units = [0u16; 2];
        for &word in char::from_u32(cp).unwrap().encode_utf16(&mut units).iter() {
            self.carry = (self.carry << 16) | u32::from(word);
            self.bits += 16;
            while self.bits >= 6 {
                self.bits -= 6;
                out.push(BASE64[((self.carry >> self.bits) & 63) as usize]);
            }
            self.carry &= (1 << self.bits) - 1;
        }
    }

    pub(super) fn finish(&mut self, next: Option<u8>, out: &mut Vec<u8>) {
        if !self.shifted {
            return;
        }
        self.shifted = false;
        if self.bits != 0 {
            out.push(BASE64[(self.carry << (6 - self.bits)) as usize]);
        }
        if next.is_none_or(|byte| byte == b'-' || BASE64.contains(&byte)) {
            out.push(b'-');
        }
        self.bits = 0;
        self.carry = 0;
    }
}
