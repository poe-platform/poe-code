use safe_bash_byte_codec_engine::{
    Status,
    deflate::{Encoder, deflate, deflate_chunks},
};

#[test]
fn compression_matches_production_legacy_hash_at_each_level() {
    // CRCs over all four patterns and levels 1–9, generated independently with
    // @poe-code/compression transformBytes (pako with legacyHash enabled).
    for (size, expected, expected_layout) in [
        (0, 0x2e652bb4, 0xc4491d55),
        (3, 0x0cd314f6, 0xf64fee8a),
        (258, 0xcac7566f, 0x66fa6449),
        (262, 0xf46453f6, 0x4bcd3444),
        (16383, 0x3fbfd288, 0x10cf7ddc),
        (65536, 0xb52e266a, 0x78e5b05f),
        (131073, 0x67790053, 0x80f62a7b),
    ] {
        let mut checksum = 0;
        let mut layout_checksum = 0;
        for pattern in 0..4 {
            let mut seed = 1u32;
            let data: Vec<u8> = (0..size)
                .map(|i| {
                    seed ^= seed << 13;
                    seed ^= seed >> 17;
                    seed ^= seed << 5;
                    match pattern {
                        0 => 0,
                        1 => ((i * 17 + i / 7) % 251) as u8,
                        2 => seed as u8,
                        _ if i % 5000 < 4300 => ((i >> 5) ^ (i % 5) ^ (i >> 9)) as u8,
                        _ => seed as u8,
                    }
                })
                .collect();
            for level in 1..=9 {
                let mut emitted = Vec::new();
                let output = deflate(&data, level, Vec::new(), |chunk| {
                    emitted.extend_from_slice(chunk);
                });
                assert!(output.starts_with(&emitted));
                let mut streamed = Vec::new();
                let mut final_chunks = 0;
                deflate_chunks(&data, level, |chunk, last| {
                    assert_eq!(final_chunks, 0);
                    final_chunks += usize::from(last);
                    streamed.extend_from_slice(chunk);
                    layout_checksum =
                        zlib_rs::crc32::crc32(layout_checksum, &(chunk.len() as u32).to_be_bytes());
                    layout_checksum = zlib_rs::crc32::crc32(layout_checksum, &[u8::from(last)]);
                });
                assert_eq!(final_chunks, 1);
                assert_eq!(streamed, output);
                checksum = zlib_rs::crc32::crc32(checksum, &output);
                let mut decoded = vec![0; size + 1];
                let mut decoder = zlib_rs::Inflate::new(false, 15);
                assert_eq!(
                    decoder.decompress(&output, &mut decoded, zlib_rs::InflateFlush::Finish),
                    Ok(zlib_rs::Status::StreamEnd),
                    "size={size} pattern={pattern} level={level}"
                );
                assert_eq!(decoder.total_out() as usize, size);
                assert_eq!(&decoded[..size], data);
                for (window, capacity) in [(if size <= 262 { 1 } else { 263 }, 17), (32768, 4096)] {
                    let mut encoder = Encoder::new(level);
                    let mut at = 0;
                    let mut encoded = Vec::new();
                    let mut buffer = vec![0; capacity];
                    loop {
                        let end = data.len().min(at + window);
                        let step = encoder.push(&data[at..end], &mut buffer, end == data.len());
                        at += step.read;
                        encoded.extend_from_slice(&buffer[..step.written]);
                        if step.status == Status::End {
                            break;
                        }
                        assert!(step.read > 0 || step.written > 0);
                    }
                    assert_eq!(at, size);
                    assert_eq!(
                        encoded, output,
                        "size={size} pattern={pattern} level={level} window={window}"
                    );
                }
            }
        }
        assert_eq!(checksum, expected, "size={size}");
        // Captured from the collecting encoder before bounded emission.
        assert_eq!(
            layout_checksum, expected_layout,
            "chunk layout at size={size}"
        );
    }
}

#[test]
fn output_backpressure_and_final_empty_input_preserve_the_stream() {
    let input = b"hello hello hello";
    let mut encoder = Encoder::new(6);
    let step = encoder.push(input, &mut [], false);
    assert_eq!(
        (step.read, step.written, step.status),
        (input.len(), 0, Status::Input)
    );
    let step = encoder.push(&[], &mut [], true);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::Output)
    );
    let mut output = Vec::new();
    loop {
        let mut byte = [0];
        let step = encoder.push(&[], &mut byte, true);
        output.extend_from_slice(&byte[..step.written]);
        if step.status == Status::End {
            break;
        }
        assert_eq!(step.written, 1);
    }
    assert_eq!(output, [203, 72, 205, 201, 201, 87, 200, 64, 144, 0]);
    let step = encoder.push(b"ignored", &mut [0; 4], true);
    assert_eq!((step.read, step.written, step.status), (0, 0, Status::End));
}
