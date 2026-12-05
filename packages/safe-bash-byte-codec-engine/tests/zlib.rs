use safe_bash_byte_codec_engine::{Status, zlib::Encoder};

#[test]
fn framing_and_stored_blocks_match_production_at_all_levels() {
    // CRCs over raw/zlib/gzip, levels 0–9, generated with the production
    // createByteCodec using these exact input and output windows.
    for (window, capacity, size, expected) in [
        (1, 1, 0, 0xe5eadb61),
        (1, 1, 3, 0x54a501ef),
        (1, 1, 262, 0x424d6303),
        (263, 17, 0, 0xe5eadb61),
        (263, 17, 3, 0x54a501ef),
        (263, 17, 262, 0x424d6303),
        (263, 17, 65537, 0xf3d3d3ed),
        (65536, 65536, 0, 0xe5eadb61),
        (65536, 65536, 3, 0x54a501ef),
        (65536, 65536, 262, 0x424d6303),
        (65536, 65536, 65537, 0x34928564),
    ] {
        let input: Vec<u8> = (0..size).map(|i| ((i * 17 + i / 7) % 251) as u8).collect();
        let mut crc = 0;
        for bits in [-15, 15, 31] {
            for level in 0..=9 {
                let mut encoder = Encoder::new(level, bits).unwrap();
                let mut output = vec![0; capacity];
                let mut encoded = Vec::new();
                let mut read = 0;
                loop {
                    let end = size.min(read + window);
                    let step = encoder.push(&input[read..end], &mut output, end == size);
                    read += step.read;
                    encoded.extend_from_slice(&output[..step.written]);
                    if step.status == Status::End {
                        break;
                    }
                    assert_ne!(step.status, Status::Invalid);
                    assert!(step.read > 0 || step.written > 0);
                }
                assert_eq!(read, size);
                crc = zlib_rs::crc32::crc32(crc, &encoded);
                let mut decoder = zlib_rs::Inflate::new(bits > 0, bits.unsigned_abs() as u8);
                let mut decoded = vec![0; size + 1];
                assert_eq!(
                    decoder.decompress(&encoded, &mut decoded, zlib_rs::InflateFlush::Finish),
                    Ok(zlib_rs::Status::StreamEnd)
                );
                assert_eq!(decoder.total_out() as usize, size);
                assert_eq!(&decoded[..size], input);
            }
        }
        assert_eq!(
            crc, expected,
            "window={window} capacity={capacity} size={size}"
        );
    }
}

#[test]
fn validates_parameters_and_finishes_empty_input_once() {
    for level in [-2, 10] {
        assert!(Encoder::new(level, 15).is_none());
    }
    for bits in [-16, -14, 0, 14, 16, 30, 32, 47] {
        assert!(Encoder::new(6, bits).is_none());
    }
    let mut encoder = Encoder::new(-1, 15).unwrap();
    let step = encoder.push(b"hello hello hello", &mut [], false);
    assert_eq!(
        (step.read, step.written, step.status),
        (0, 0, Status::Output)
    );
    let mut output = [0; 32];
    let step = encoder.push(b"hello hello hello", &mut output, false);
    assert_eq!((step.read, step.status), (17, Status::Input));
    assert_eq!(&output[..step.written], &[0x78, 0x9c]);
    let step = encoder.push(&[], &mut output, true);
    assert_eq!(step.status, Status::End);
    assert_eq!(
        &output[..step.written],
        &[203, 72, 205, 201, 201, 87, 200, 64, 144, 0, 58, 46, 6, 125]
    );
    let step = encoder.push(b"ignored", &mut output, true);
    assert_eq!((step.read, step.written, step.status), (0, 0, Status::End));
}
