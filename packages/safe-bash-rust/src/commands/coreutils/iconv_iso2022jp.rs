#[derive(Default, PartialEq, Eq)]
pub(super) enum Iso2022Jp {
    #[default]
    Ascii,
    Roman,
    Jis0208,
}

impl Iso2022Jp {
    pub(super) fn decode(&mut self, input: &[u8]) -> Result<(usize, Option<u32>), (usize, bool)> {
        let first = input[0];
        if first == 0x1b {
            if input.len() < 3 {
                return Err((0, true));
            }
            let next = match &input[1..3] {
                b"(B" => Some(Self::Ascii),
                b"(J" => Some(Self::Roman),
                b"$@" | b"$B" => Some(Self::Jis0208),
                _ => None,
            };
            if let Some(next) = next {
                *self = next;
                return Ok((3, None));
            }
            // iconv passes unknown designations through as ordinary bytes.
        }
        if first >= 0x80 {
            return Err((1, false));
        }
        if *self != Self::Jis0208 || first <= 0x20 || first == 0x7f {
            let cp = match (&*self, first) {
                (Self::Roman, 0x5c) => 0xa5,
                (Self::Roman, 0x7e) => 0x203e,
                _ => u32::from(first),
            };
            return Ok((1, Some(cp)));
        }
        if input.len() < 2 {
            return Err((0, true));
        }
        if !(0x21..=0x7e).contains(&input[1]) || (0x29..=0x2f).contains(&first) || first > 0x74 {
            return Err((1, false));
        }
        // Reuse the existing JIS table, excluding WHATWG extensions and restoring
        // the six JIS punctuation mappings that differ from Windows mappings.
        let mut units = [0u16; 2];
        let (result, _, written) = encoding_rs::EUC_JP
            .new_decoder_without_bom_handling()
            .decode_to_utf16_without_replacement(
                &[first | 0x80, input[1] | 0x80],
                &mut units,
                true,
            );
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
            cp => u32::from(cp),
        };
        Ok((2, Some(cp)))
    }

    pub(super) fn encode(&mut self, cp: u32, out: &mut Vec<u8>) -> bool {
        if cp < 0x80 {
            if *self != Self::Roman || cp <= 0x20 || matches!(cp, 0x5c | 0x7e | 0x7f) {
                self.shift(Self::Ascii, out);
            }
            out.push(cp as u8);
            return true;
        }
        if matches!(cp, 0xa5 | 0x203e) {
            self.shift(Self::Roman, out);
            out.push(if cp == 0xa5 { 0x5c } else { 0x7e });
            return true;
        }
        let cp = match cp {
            0xff5e | 0x2225 | 0xff0d | 0xffe0 | 0xffe1 | 0xffe2 => return false,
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
        let (result, _, written) = encoding_rs::EUC_JP
            .new_encoder()
            .encode_from_utf8_without_replacement(ch.encode_utf8(&mut utf8), &mut bytes, true);
        if result != encoding_rs::EncoderResult::InputEmpty
            || written != 2
            || !(0xa1..=0xf4).contains(&bytes[0])
            || (0xa9..=0xaf).contains(&bytes[0])
        {
            return false;
        }
        self.shift(Self::Jis0208, out);
        out.extend_from_slice(&[bytes[0] & 0x7f, bytes[1] & 0x7f]);
        true
    }

    pub(super) fn shift(&mut self, next: Self, out: &mut Vec<u8>) {
        if *self != next {
            out.extend_from_slice(match next {
                Self::Ascii => b"\x1b(B",
                Self::Roman => b"\x1b(J",
                Self::Jis0208 => b"\x1b$B",
            });
            *self = next;
        }
    }
}
