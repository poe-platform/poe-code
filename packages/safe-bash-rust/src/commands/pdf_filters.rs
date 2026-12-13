// Filters apply in dictionary order. Raw inspection and page copying retain the encoded bytes.
use super::{Objects, Value};
use crate::commands::codecs::{decode_lzw, gzip_decompress_bounded, inflate_raw_bounded};
use safe_bash_checksum_engine::adler32;
use safe_bash_byte_codec_engine::{Status as CodecStatus, pdf::{Decoder as PdfFilterDecoder, Format as PdfFilterFormat}};
use std::borrow::Cow;

impl<'a> Objects<'a> {
    pub(super) fn stream_offset(&self, mut cursor: super::Cursor<'a>) -> Option<usize> {
        cursor.skip();
        let rest = cursor.0.strip_prefix(b"stream")?;
        let rest = rest.strip_prefix(b"\r\n").or_else(|| rest.strip_prefix(b"\r"))
            .or_else(|| rest.strip_prefix(b"\n")).unwrap_or(rest);
        (rest.as_ptr() as usize).checked_sub(self.bytes.as_ptr() as usize).filter(|offset| *offset <= self.bytes.len())
    }

    pub(super) fn filter_value(&mut self, mut value: Value<'a>) -> Option<Value<'a>> {
        for _ in 0..100 {
            let Value::Ref(id) = value else {
                return Some(value);
            };
            value = self.object(id)?.0;
        }
        None
    }

    pub(super) fn generalized_filters(&mut self, dict: &Value<'a>) -> Option<bool> {
        let Some(filter) = dict.get(b"Filter") else { return Some(true); };
        let filters = match self.filter_value(filter.clone())? {
            Value::Array(items) => items,
            value => vec![value],
        };
        for filter in filters {
            let filter = self.filter_value(filter)?;
            if !matches!(filter.word(), Some(b"/FlateDecode" | b"/Fl" | b"/LZWDecode" | b"/LZW" | b"/ASCIIHexDecode" | b"/AHx" | b"/ASCII85Decode" | b"/A85")) {
                return Some(false);
            }
        }
        Some(true)
    }

    pub(super) fn decode<'b>(&mut self, dict: &Value<'a>, mut bytes: Cow<'b, [u8]>) -> Option<Cow<'b, [u8]>> {
        self.decode_error = None;
        if let Some(filter) = dict.get(b"Filter") {
            let filters = match self.filter_value(filter.clone())? {
                Value::Array(v) => v,
                item => vec![item],
            };
            let params = match dict.get(b"DecodeParms") {
                Some(v) => Some(self.filter_value(v.clone())?),
                None => None,
            };
            let mut index = 0;
            for filter in filters {
                let filter = self.filter_value(filter)?;
                let Some(name) = filter.word().and_then(|s| s.strip_prefix(b"/")) else {
                    continue;
                };
                let parms = match &params {
                    Some(Value::Array(items)) => items.get(index),
                    other => other.as_ref(),
                };
                index += 1;
                let limit = self.remaining_bytes;
                let decoded = match name {
                    b"FlateDecode" | b"Fl" | b"LZWDecode" | b"LZW" => {
                        let parms = match parms {
                            Some(p) => Some(self.filter_value(p.clone())?),
                            None => None,
                        };
                        let mut data = if matches!(name, b"LZWDecode" | b"LZW") {
                            let early = match parms.as_ref().and_then(|p| p.get(b"EarlyChange")) {
                                Some(v) => self.filter_value(v.clone())?.number().unwrap_or(1.),
                                None => 1.,
                            };
                            let mut out = Vec::new();
                            decode_lzw(&bytes, early, limit, &mut out).inspect_err(|error| {
                                self.decoded_byte_limit_exceeded |= *error == "LZW output exceeds byte limit";
                            }).ok()?;
                            out
                        } else {
                            if self.qpdf {
                                if bytes.is_empty() { bytes = Cow::Owned(Vec::new()); continue; }
                                let error = match bytes.as_ref() {
                                    [cmf, flags, ..] if u16::from_be_bytes([*cmf, *flags]) % 31 != 0 => Some("incorrect header check"),
                                    [cmf, _, ..] if cmf & 15 != 8 => Some("unknown compression method"),
                                    [cmf, _, ..] if cmf >> 4 > 7 => Some("invalid window size"),
                                    [_] => {
                                        self.decode_error = Some("input stream is complete but output may still be valid".into());
                                        return None;
                                    }
                                    _ => None,
                                };
                                if let Some(error) = error {
                                    self.decode_error = Some(format!("stream inflate: inflate: data: {error}"));
                                    return None;
                                }
                            }
                            flate(&bytes, limit).inspect_err(|error| {
                                self.decoded_byte_limit_exceeded |= error == "inflated data exceeds input limit";
                            }).ok()?
                        };
                        if let Some(parms) = &parms {
                            let inflated = data.len();
                            self.predict(&mut data, parms, limit)?;
                            self.remaining_bytes -= inflated.saturating_sub(data.len());
                        }
                        data
                    }
                    b"ASCIIHexDecode" | b"AHx" | b"ASCII85Decode" | b"A85" | b"RunLengthDecode" | b"RL" => {
                        let format = match name {
                            b"ASCIIHexDecode" | b"AHx" => PdfFilterFormat::Hex,
                            b"ASCII85Decode" | b"A85" => PdfFilterFormat::Ascii85,
                            _ => PdfFilterFormat::RunLength,
                        };
                        let mut data = bytes.as_ref();
                        if self.qpdf && matches!(format, PdfFilterFormat::RunLength) {
                            let mut at = 0;
                            while let Some(&control) = data.get(at) {
                                if control == 128 { break; }
                                if control > 128 && at + 1 == data.len() {
                                    data = &data[..at];
                                    break;
                                }
                                at += if control < 128 { control as usize + 2 } else { 2 };
                            }
                        }
                        match byte_filter(data, format, limit) {
                            Ok(data) => data,
                            Err((CodecStatus::InvalidHex, position)) => {
                                let invalid = *bytes.get(position.checked_sub(1)?)?;
                                self.decode_error = Some(format!("character out of range during base Hex decode: {}", String::from_utf8_lossy(&[invalid])));
                                return None;
                            }
                            Err((status, _)) => {
                                self.decoded_byte_limit_exceeded |= status == CodecStatus::Output;
                                return None;
                            }
                        }
                    }
                    b"DCTDecode" | b"DCT" | b"JPXDecode" | b"JBIG2Decode" | b"Crypt" => continue,
                    b"Identity" if !self.qpdf => continue,
                    _ => return None,
                };
                self.remaining_bytes = self.remaining_bytes.checked_sub(decoded.len()).or_else(|| {
                    self.decoded_byte_limit_exceeded = true;
                    None
                })?;
                bytes = Cow::Owned(decoded);
            }
        }
        if matches!(bytes, Cow::Borrowed(_)) {
            self.remaining_bytes = self.remaining_bytes.checked_sub(bytes.len()).or_else(|| {
                self.decoded_byte_limit_exceeded = true;
                None
            })?;
        }
        Some(bytes)
    }
    fn predict(&mut self, data: &mut Vec<u8>, parms: &Value<'a>, limit: usize) -> Option<()> {
        let mut num = |key: &[u8], default| {
            let mut entry = parms.get(key);
            if key == b"BitsPerComponent" {
                entry = entry.or_else(|| parms.get(b"BPC"));
            }
            match entry {
                Some(v) => Some(self.filter_value(v.clone())?.number().unwrap_or(default)),
                None => Some(default),
            }
        };
        let predictor = num(b"Predictor", 1.)?;
        if predictor <= 1. {
            return Some(());
        }
        let integer =
            |n: f64| (n >= 1. && n.fract() == 0. && n <= u32::MAX as f64).then_some(n as usize);
        let predictor = integer(predictor)?;
        let colors = integer(num(b"Colors", 1.)?)?;
        let bits = integer(num(b"BitsPerComponent", 8.)?)?;
        let columns = integer(num(b"Columns", 1.)?)?;
        if !matches!(bits, 1 | 2 | 4 | 8 | 16) {
            return None;
        }
        let samples = colors.checked_mul(columns)?;
        let row_bits = samples.checked_mul(bits)?;
        let width = row_bits.div_ceil(8);
        let stride = (colors * bits).div_ceil(8);
        if width > limit {
            self.decoded_byte_limit_exceeded = true;
            return None;
        }
        if predictor == 2 {
            if self.qpdf {
                let padded = data.len().div_ceil(width).checked_mul(width)?;
                if padded > limit {
                    self.decoded_byte_limit_exceeded = true;
                    return None;
                }
                data.resize(padded, 0);
            } else {
                data.truncate(data.len() / width * width);
            }
            for row in data.chunks_exact_mut(width) {
                match bits {
                    8 => {
                        for i in colors..width {
                            row[i] = row[i].wrapping_add(row[i - colors]);
                        }
                    }
                    16 => {
                        for i in (stride..width).step_by(2) {
                            let word = |i: usize| u16::from_be_bytes([row[i], row[i + 1]]);
                            let sample = word(i).wrapping_add(word(i - stride));
                            row[i..i + 2].copy_from_slice(&sample.to_be_bytes());
                        }
                    }
                    _ => {
                        let mask = (1u8 << bits) - 1;
                        for sample in colors..samples {
                            let bit = sample * bits;
                            let shift = 8 - bits - bit % 8;
                            let prior = bit - colors * bits;
                            let delta = row[bit / 8] >> shift;
                            let left = row[prior / 8] >> (8 - bits - prior % 8);
                            row[bit / 8] = (row[bit / 8] & !(mask << shift))
                                | ((delta.wrapping_add(left) & mask) << shift);
                        }
                        if row_bits % 8 != 0 {
                            row[width - 1] &= 255 << (8 - row_bits % 8);
                        }
                    }
                }
            }
        } else if (10..=15).contains(&predictor) {
            // Decode directly in the inflated buffer, then strip the row markers.
            let pitch = width.checked_add(1)?;
            let rows = data.len() / pitch;
            for i in 0..rows {
                let (before, rest) = data.split_at_mut(i * pitch);
                let previous = if i == 0 {
                    &[]
                } else {
                    &before[before.len() - width..]
                };
                let filter = rest[0];
                super::super::png_pixels::unfilter_row(
                    &mut rest[1..pitch],
                    previous,
                    stride,
                    filter,
                )
                .ok()?;
            }
            for i in 0..rows {
                data.copy_within(i * pitch + 1..(i + 1) * pitch, i * width);
            }
            data.truncate(rows * width);
        } else {
            return None;
        }
        Some(())
    }
}

fn flate(bytes: &[u8], limit: usize) -> Result<Vec<u8>, String> {
    let invalid = "invalid Flate stream";
    if bytes.starts_with(&[31, 139]) {
        return gzip_decompress_bounded(bytes, limit);
    }
    if let [cmf, flags, payload @ ..] = bytes
        && cmf & 15 == 8
        && u16::from_be_bytes([*cmf, *flags]) % 31 == 0
    {
        if flags & 32 != 0 {
            return Err(invalid.into());
        }
        let (decoded, consumed) = inflate_raw_bounded(payload, limit)?;
        return (payload.get(consumed..consumed + 4).ok_or(invalid)? == adler32(&decoded, 1).to_be_bytes())
            .then_some(decoded).ok_or_else(|| invalid.into());
    }
    Ok(inflate_raw_bounded(bytes, limit)?.0)
}

fn byte_filter(bytes: &[u8], format: PdfFilterFormat, limit: usize) -> Result<Vec<u8>, (CodecStatus, usize)> {
    let mut codec = PdfFilterDecoder::new(format);
    let mut output = Vec::new();
    let mut buffer = [0; 4096];
    let mut at = 0;
    loop {
        let capacity = buffer.len().min(limit - output.len());
        let step = codec.push(&bytes[at..], &mut buffer[..capacity], true);
        at += step.read;
        output.extend_from_slice(&buffer[..step.written]);
        match step.status {
            CodecStatus::End => return Ok(output),
            CodecStatus::Output if output.len() < limit => {}
            status => return Err((status, at)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_hex_is_distinct_from_a_decoder_output_limit() {
        assert_eq!(byte_filter(b"00z", PdfFilterFormat::Hex, 2), Err((CodecStatus::InvalidHex, 3)));
        assert_eq!(byte_filter(b"0000z", PdfFilterFormat::Hex, 0), Err((CodecStatus::Output, 2)));
    }

    #[test]
    fn partial_groups_and_repeated_bytes_obey_the_output_limit() {
        for (format, bytes, limit, expected) in [
            (PdfFilterFormat::Hex, b"a>ignored".as_slice(), 1, Some(vec![0xa0])),
            (PdfFilterFormat::Hex, b"00a>", 1, None),
            (PdfFilterFormat::Ascii85, b"z~>", 3, None),
            (PdfFilterFormat::Ascii85, b"!!~>", 0, None),
            (PdfFilterFormat::Ascii85, b"!~>", 8, None),
            (PdfFilterFormat::RunLength, &[129, 9], 127, None),
            (PdfFilterFormat::RunLength, &[0, 1, 254], 4, Some(vec![1, 0, 0, 0])),
        ] {
            assert_eq!(byte_filter(bytes, format, limit).ok(), expected);
        }
    }
}
