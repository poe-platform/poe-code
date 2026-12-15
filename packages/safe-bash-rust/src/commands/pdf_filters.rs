// Filters apply in dictionary order. Raw inspection and page copying retain the encoded bytes.
use super::{Memory, Objects, Value};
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

    pub(super) fn flate_filter(&mut self, dict: &Value<'a>) -> Option<bool> {
        let Some(filter) = dict.get(b"Filter") else { return Some(false); };
        let filter = match self.filter_value(filter.clone())? {
            Value::Array(mut filters) if filters.len() == 1 => self.filter_value(filters.pop()?)?,
            value => value,
        };
        Some(matches!(filter.word(), Some(b"/FlateDecode" | b"/Fl")))
    }

    pub(super) fn decodable_filters(&mut self, dict: &Value<'a>, level: &str) -> Option<bool> {
        let Some(filter) = dict.get(b"Filter") else { return Some(true); };
        if level == "none" { return Some(false); }
        let filters = match self.filter_value(filter.clone())? {
            Value::Array(items) => items,
            value => vec![value],
        };
        for filter in filters {
            let filter = self.filter_value(filter)?;
            match filter.word() {
                Some(b"/FlateDecode" | b"/Fl" | b"/LZWDecode" | b"/LZW" | b"/ASCIIHexDecode" | b"/AHx" | b"/ASCII85Decode" | b"/A85") => {},
                Some(b"/RunLengthDecode" | b"/RL") if matches!(level, "specialized" | "all") => {},
                _ => return Some(false),
            }
        }
        Some(true)
    }

    pub(super) fn recompressible_flate(&mut self, dict: &Value<'a>, level: &str) -> Option<bool> {
        if level == "none" { return Some(false); }
        let filters = match self.filter_value(dict.get(b"Filter")?.clone())? {
            Value::Array(items) => items,
            value => vec![value],
        };
        let mut flate = false;
        for filter in filters {
            let filter = self.filter_value(filter)?;
            match filter.word() {
                Some(b"/FlateDecode" | b"/Fl") => flate = true,
                Some(b"/LZWDecode" | b"/LZW" | b"/ASCIIHexDecode" | b"/AHx" | b"/ASCII85Decode" | b"/A85") => {},
                Some(b"/RunLengthDecode" | b"/RL") if level != "generalized" => {},
                _ => return Some(false),
            }
        }
        Some(flate)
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
                            decode_lzw_budgeted(&bytes, early, limit, &mut out, &self.tokens.memory).inspect_err(|error| {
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
                            let recovery = self.flate_recovery.filter(|_| !self.qpdf);
                            let memory = self.tokens.memory.clone().or_else(|| recovery.map(|r| r.memory.clone()));
                            flate(&bytes, limit, &memory, recovery).inspect_err(|error| {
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
                        match byte_filter(data, format, limit, &self.tokens.memory) {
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
                if padded > data.capacity() {
                    self.tokens.reserve(padded)?;
                    data.try_reserve_exact(padded - data.len()).ok()?;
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


fn append_decoded(output: &mut Vec<u8>, bytes: &[u8], limit: usize, memory: &Memory) -> Result<(), String> {
    let size = output.len().checked_add(bytes.len()).filter(|&size| size <= limit)
        .ok_or("inflated data exceeds input limit")?;
    if size > output.capacity() {
        let capacity = size.max(output.capacity().saturating_mul(2)).min(limit);
        if let Some(memory) = memory { memory.reserve(capacity)?; }
        output.try_reserve_exact(capacity - output.len()).map_err(|_| super::WORKING_MEMORY_LIMIT)?;
    }
    output.extend_from_slice(bytes);
    Ok(())
}

fn decode_lzw_budgeted(input: &[u8], early: f64, limit: usize, output: &mut Vec<u8>, memory: &Memory) -> Result<(), &'static str> {
    let Some(owner) = memory else { return decode_lzw(input, early, limit, output); };
    owner.reserve(4096 + std::mem::size_of::<safe_bash_byte_codec_engine::Decoder>()).map_err(|_| super::WORKING_MEMORY_LIMIT)?;
    let mut decoder = safe_bash_byte_codec_engine::Decoder::new(early);
    let mut buffer = [0u8; 4096];
    let mut at = 0;
    loop {
        mcp_protocol_rust::cooperate::block_on(mcp_protocol_rust::cooperate::yield_now());
        let maximum = buffer.len().min(limit.saturating_sub(output.len()));
        let step = decoder.push(&input[at..input.len().min(at + 1024)], &mut buffer[..maximum]);
        at += step.read;
        append_decoded(output, &buffer[..step.written], limit, memory).map_err(|_| super::WORKING_MEMORY_LIMIT)?;
        match step.status {
            CodecStatus::End => return Ok(()),
            CodecStatus::Output if output.len() >= limit => return Err("LZW output exceeds byte limit"),
            CodecStatus::Invalid => return Err("Invalid LZW code"),
            CodecStatus::Input if at == input.len() => return Err("Truncated LZW stream"),
            _ => {}
        }
    }
}

fn flate(bytes: &[u8], limit: usize, memory: &Memory, recovery: Option<&super::FlateRecovery<'_>>) -> Result<Vec<u8>, String> {
    let invalid = "invalid Flate stream";
    let zlib = match bytes {
        [cmf, flags, payload @ ..] if cmf & 15 == 8 && u16::from_be_bytes([*cmf, *flags]) % 31 == 0 => {
            if cmf >> 4 > 7 || flags & 32 != 0 { return Err(invalid.into()); }
            Some(payload)
        }
        _ => None,
    };
    let gzip = bytes.starts_with(&[31, 139]);
    // Keep the established wrapped decoder for strict shared-memory callers.
    let raw_zlib = zlib.is_some() && (recovery.is_some() || memory.is_none());
    let payload = if raw_zlib { zlib.unwrap() } else { bytes };
    let mut checksum = 1;
    let (output, consumed) = if memory.is_some() || recovery.is_some() {
        let _scratch = memory.as_ref().map(|owner| owner.reserve_temporary(
            65536 + 4096 + std::mem::size_of::<zlib_rs::Inflate>(),
        )).transpose()?;
        // Decode zlib's raw payload once so StreamEnd proves the DEFLATE data is
        // complete independently of its checksum. Gzip retains wrapper checks.
        let wrapped = gzip || (zlib.is_some() && !raw_zlib);
        let window = if gzip { 31 } else if raw_zlib { (bytes[0] >> 4) + 8 } else { 15 };
        let mut decoder = zlib_rs::Inflate::new(wrapped, window);
        let mut output = Vec::new();
        let mut buffer = [0u8; 4096];
        let mut at = 0;
        loop {
            mcp_protocol_rust::cooperate::block_on(mcp_protocol_rust::cooperate::yield_now());
            if let Some(recovery) = recovery { recovery.budget.check_cancelled()?; }
            let input = decoder.total_in();
            let produced = decoder.total_out();
            let maximum = buffer.len().min(limit.saturating_sub(output.len()).saturating_add(1));
            let result = decoder.decompress(&payload[at..payload.len().min(at + 4096)], &mut buffer[..maximum], zlib_rs::InflateFlush::NoFlush);
            let read = (decoder.total_in() - input) as usize;
            let written = (decoder.total_out() - produced) as usize;
            at += read;
            append_decoded(&mut output, &buffer[..written], limit, memory)?;
            if raw_zlib { checksum = adler32(&buffer[..written], checksum); }
            match result {
                Ok(zlib_rs::Status::StreamEnd) if gzip && at < payload.len() => { drop(decoder); decoder = zlib_rs::Inflate::new(true, 31); }
                Ok(zlib_rs::Status::StreamEnd) => break (output, at),
                Err(_) => return Err(invalid.into()),
                _ if read == 0 && written == 0 => return Err("unexpected end of file".into()),
                _ => {}
            }
        }
    } else if gzip {
        return gzip_decompress_bounded(bytes, limit);
    } else {
        let decoded = inflate_raw_bounded(payload, limit)?;
        if raw_zlib { checksum = adler32(&decoded.0, 1); }
        decoded
    };
    if raw_zlib {
        let trailer = &payload[consumed..];
        if trailer.is_empty() && let Some(recovery) = recovery {
            recovery.record()?;
        } else if trailer.get(..4) != Some(checksum.to_be_bytes().as_slice()) {
            return Err(invalid.into());
        }
    }
    Ok(output)
}

fn byte_filter(bytes: &[u8], format: PdfFilterFormat, limit: usize, memory: &Memory) -> Result<Vec<u8>, (CodecStatus, usize)> {
    if let Some(memory) = memory { memory.reserve(4096 + std::mem::size_of::<PdfFilterDecoder>()).map_err(|_| (CodecStatus::Output, 0))?; }
    let mut codec = PdfFilterDecoder::new(format);
    let mut output = Vec::new();
    let mut buffer = [0; 4096];
    let mut at = 0;
    loop {
        let capacity = buffer.len().min(limit - output.len());
        let step = codec.push(&bytes[at..], &mut buffer[..capacity], true);
        at += step.read;
        append_decoded(&mut output, &buffer[..step.written], limit, memory).map_err(|_| (CodecStatus::Output, at))?;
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
    fn sequential_flate_releases_workspace_but_retains_decoded_buffers() {
        let data = b"0 0 0 rg 0 0 1 1 re f";
        let bytes = crate::commands::codecs::zlib_compress(data);
        let guard = crate::budget::AllocationGuard::new(128 * 1024);
        let memory = Some(guard.scope());
        let mut decoded = Vec::new();
        for count in 1..=400 {
            decoded.push(flate(&bytes, data.len(), &memory, None).unwrap());
            assert_eq!(decoded.last().unwrap(), data);
            assert_eq!(guard.current_bytes(), count * data.len());
        }
        drop(decoded);
        drop(memory);
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn failed_flate_releases_workspace_without_retiring_output_admission() {
        let data = b"ABC";
        let bytes = crate::commands::codecs::zlib_compress(data);
        let mut bad_checksum = bytes.clone();
        *bad_checksum.last_mut().unwrap() ^= 1;
        for (input, limit, retained) in [
            (bad_checksum.as_slice(), data.len(), data.len()),
            (&bytes[..bytes.len() - 4], data.len(), data.len()),
            (&[0x78, 0x9c, 0x07], data.len(), 0),
            (bytes.as_slice(), data.len() - 1, 0),
        ] {
            let guard = crate::budget::AllocationGuard::new(128 * 1024);
            let memory = Some(guard.scope());
            for count in 1..=4 {
                assert!(flate(input, limit, &memory, None).is_err());
                assert_eq!(guard.current_bytes(), count * retained);
            }
            assert_eq!(flate(&bytes, data.len(), &memory, None).unwrap(), data);
            assert_eq!(guard.current_bytes(), 4 * retained + data.len());
            drop(memory);
            assert_eq!(guard.current_bytes(), 0);
        }
    }

    #[test]
    fn cancelled_flate_releases_workspace() {
        let bytes = crate::commands::codecs::zlib_compress(b"ABC");
        let budget = crate::ExecutionBudget::default();
        let recovered = super::super::FlateRecovery::new(&budget, false);
        let memory = Some(budget.alloc_guard.scope());
        budget.cancel_token.cancel();
        assert!(flate(&bytes, 3, &memory, Some(&recovered)).is_err());
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert!(!recovered.recovered.get());
    }

    #[test]
    fn flate_workspace_and_output_share_live_capacity() {
        let workspace = 65536 + 4096 + std::mem::size_of::<zlib_rs::Inflate>();
        let bytes = crate::commands::codecs::zlib_compress(b"ABC");
        // A live sibling decoder leaves too little capacity for another decoder.
        let guard = crate::budget::AllocationGuard::new(2 * workspace - 1);
        let sibling = guard.scope();
        let scratch = sibling.reserve_temporary(workspace).unwrap();
        let decoder = zlib_rs::Inflate::new(true, 15);
        assert!(flate(&bytes, 3, &Some(guard.scope()), None).is_err());
        assert_eq!(guard.current_bytes(), workspace);
        drop(decoder);
        drop(scratch);
        assert_eq!(flate(&bytes, 3, &Some(guard.scope()), None).unwrap(), b"ABC");
        assert_eq!(guard.current_bytes(), 0);

        // Workspace must remain charged while decoded output is allocated.
        let guard = crate::budget::AllocationGuard::new(workspace + 2);
        let memory = Some(guard.scope());
        assert!(flate(&bytes, 3, &memory, None).is_err());
        assert!(memory.as_ref().unwrap().failed());
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn budgeted_flate_preserves_wrappers_and_concatenated_gzip() {
        let zlib = crate::commands::codecs::zlib_compress(b"ABC");
        let gzip = crate::commands::codecs::gzip_compress(b"ABC");
        for (bytes, expected) in [
            (zlib.clone(), b"ABC".as_slice()),
            (zlib[2..zlib.len() - 4].to_vec(), b"ABC"),
            (gzip.clone(), b"ABC"),
            ([gzip.clone(), gzip].concat(), b"ABCABC"),
        ] {
            let guard = crate::budget::AllocationGuard::new(1048576);
            assert_eq!(flate(&bytes, 32, &Some(guard.scope()), None).unwrap(), expected);
            assert_eq!(guard.current_bytes(), 0);
            assert!(flate(&bytes, expected.len() - 1, &Some(guard.scope()), None).is_err());
            assert_eq!(guard.current_bytes(), 0);
        }
        let guard = crate::budget::AllocationGuard::new(2048);
        assert!(flate(&zlib, 32, &Some(guard.scope()), None).is_err());
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn flate_recovery_requires_a_complete_payload_and_an_absent_trailer() {
        let data = vec![b'A'; 9000];
        let zlib = crate::commands::codecs::zlib_compress(&data);
        for shared in [false, true] {
            let guard = crate::budget::AllocationGuard::new(1048576);
            let missing = &zlib[..zlib.len() - 4];
            let budget = crate::ExecutionBudget::default();
            let recovered = super::super::FlateRecovery::new(&budget, false);
            assert_eq!(flate(missing, data.len(), &shared.then(|| guard.scope()), Some(&recovered)).unwrap(), data);
            assert!(recovered.recovered.get());
            assert_eq!(guard.current_bytes(), 0);
            let mut mismatch = zlib.clone();
            *mismatch.last_mut().unwrap() ^= 1;
            for bytes in [
                &zlib[..zlib.len() / 2], &zlib[..zlib.len() - 3], &zlib[..zlib.len() - 2],
                &zlib[..zlib.len() - 1], &mismatch, &[0x78, 0x9c, 0x07],
            ] {
                recovered.recovered.set(false);
                assert!(flate(bytes, data.len(), &shared.then(|| guard.scope()), Some(&recovered)).is_err());
                assert!(!recovered.recovered.get());
                assert_eq!(guard.current_bytes(), 0);
            }
            recovered.recovered.set(false);
            assert_eq!(flate(missing, data.len() - 1, &shared.then(|| guard.scope()), Some(&recovered)).unwrap_err(), "inflated data exceeds input limit");
            assert!(!recovered.recovered.get());
            assert_eq!(guard.current_bytes(), 0);
            assert!(flate(missing, data.len(), &shared.then(|| guard.scope()), None).is_err());
            assert_eq!(guard.current_bytes(), 0);
        }
        let guard = crate::budget::AllocationGuard::new(2048);
        let budget = crate::ExecutionBudget::default();
        let recovered = super::super::FlateRecovery::new(&budget, false);
        assert!(flate(&zlib[..zlib.len() - 4], data.len(), &Some(guard.scope()), Some(&recovered)).is_err());
        assert!(!recovered.recovered.get());
        assert_eq!(guard.current_bytes(), 0);
    }

    #[test]
    fn malformed_hex_is_distinct_from_a_decoder_output_limit() {
        assert_eq!(byte_filter(b"00z", PdfFilterFormat::Hex, 2, &None), Err((CodecStatus::InvalidHex, 3)));
        assert_eq!(byte_filter(b"0000z", PdfFilterFormat::Hex, 0, &None), Err((CodecStatus::Output, 2)));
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
            assert_eq!(byte_filter(bytes, format, limit, &None).ok(), expected);
        }
    }
}
