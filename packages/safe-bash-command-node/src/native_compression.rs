use crate::{Host, Result};
use serde_json::{Value, json};
use std::io::{Cursor, Read, Write};

pub(super) fn run(host: &mut dyn Host, args: &[Value]) -> Result<Value> {
    let input: Vec<u8> = serde_json::from_value(args.get(1).cloned().unwrap_or(Value::Null))
        .map_err(|e| e.to_string())?;
    host.call("cryptoBound", &[json!(input.len()), json!("compression")])?;
    let options = args.get(2).ok_or("Invalid Brotli options")?;
    let mut output = Vec::new();
    if args.first().and_then(Value::as_str) == Some("encode") {
        let params = brotli::enc::BrotliEncoderParams {
            size_hint: input.len(),
            quality: options["quality"].as_i64().unwrap_or(11) as i32,
            lgwin: options["lgwin"].as_i64().unwrap_or(22) as i32,
            mode: match options["mode"].as_u64().unwrap_or(0) {
                0 => brotli::enc::backward_references::BrotliEncoderMode::BROTLI_MODE_GENERIC,
                1 => brotli::enc::backward_references::BrotliEncoderMode::BROTLI_MODE_TEXT,
                2 => brotli::enc::backward_references::BrotliEncoderMode::BROTLI_MODE_FONT,
                _ => return Err("Invalid Brotli mode".into()),
            },
            ..Default::default()
        };
        if !(0..=11).contains(&params.quality) || !(10..=24).contains(&params.lgwin) {
            return Err("Invalid Brotli options".into());
        }
        let window = input.len().next_power_of_two().min(1usize << params.lgwin);
        let _memory = host.working_memory(8 * 1024 * 1024 + window.saturating_mul(8))?;
        let mut encoder = brotli::CompressorWriter::with_params(&mut output, 4096, &params);
        for bytes in input.chunks(4096) {
            host.check()?;
            encoder.write_all(bytes).map_err(|e| e.to_string())?;
        }
        drop(encoder);
    } else {
        let _memory = host.working_memory(20 * 1024 * 1024)?;
        let mut decoder = brotli::Decompressor::new(Cursor::new(input), 4096);
        let maximum = options["maximum"].as_u64().unwrap_or(u64::MAX);
        let mut buffer = [0; 4096];
        loop {
            host.check()?;
            let count = decoder.read(&mut buffer).map_err(|e| e.to_string())?;
            if count == 0 {
                break;
            }
            let size = output.len().saturating_add(count);
            host.call("cryptoBound", &[json!(size), json!("compression")])?;
            if size as u64 > maximum {
                return Err("Output buffer is not large enough".into());
            }
            output.extend_from_slice(&buffer[..count]);
        }
    }
    host.call("cryptoBound", &[json!(output.len()), json!("compression")])?;
    Ok(json!(output))
}
