use terminal_png_rust::{image_header::Png, png};

fn chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    out.extend_from_slice(&png::crc32(&out[start..]).to_be_bytes());
}

fn header(depth: u8, color: u8) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    chunk(
        &mut out,
        b"IHDR",
        &[0, 0, 0, 1, 0, 0, 0, 1, depth, color, 0, 0, 0],
    );
    out
}

fn data(out: &mut Vec<u8>, raw: &[u8]) {
    chunk(out, b"IDAT", &png::deflate(raw));
    chunk(out, b"IEND", &[]);
}

#[test]
fn transparency_must_precede_image_data_and_cannot_replace_an_earlier_table() {
    for (color, raw, transparency, opaque) in [
        (0, vec![0, 10], vec![0, 10], [10, 10, 10, 255]),
        (
            2,
            vec![0, 10, 20, 30],
            vec![0, 10, 0, 20, 0, 30],
            [10, 20, 30, 255],
        ),
        (3, vec![0, 0], vec![0], [10, 20, 30, 255]),
    ] {
        let compressed = png::deflate(&raw);
        for first in [false, true] {
            for late in [false, true] {
                for empty_idat in [false, true] {
                    if !first && !late {
                        continue;
                    }
                    let mut bytes = header(8, color);
                    if color == 3 {
                        chunk(&mut bytes, b"PLTE", &[10, 20, 30]);
                    }
                    if first {
                        chunk(&mut bytes, b"tRNS", &transparency);
                    }
                    if late {
                        chunk(
                            &mut bytes,
                            b"IDAT",
                            if empty_idat { &[] } else { &compressed },
                        );
                    }
                    let later = if first {
                        vec![255; transparency.len()]
                    } else {
                        transparency.clone()
                    };
                    chunk(&mut bytes, b"tRNS", &later);
                    if !late || empty_idat {
                        chunk(&mut bytes, b"IDAT", &png::deflate(&raw));
                    }
                    chunk(&mut bytes, b"IEND", &[]);
                    let mut expected = opaque;
                    if first {
                        expected[3] = 0;
                    }
                    let decoded = png::decode(&bytes, 4096);
                    if late && empty_idat {
                        assert!(decoded.is_err());
                    } else {
                        assert_eq!(
                            decoded.unwrap().pixels,
                            [expected],
                            "color {color}, first {first}, late {late}, empty {empty_idat}"
                        );
                    }
                    assert_eq!(
                        Png::read(&bytes, |_| Ok(())).unwrap().transparency,
                        first.then_some(transparency.as_slice())
                    );
                }
            }
        }
    }
}

#[test]
fn invalid_transparency_lengths_are_ignored_and_do_not_block_a_valid_table() {
    for (color, raw, valid, opaque) in [
        (0, vec![0, 10], vec![0, 10], [10, 10, 10, 255]),
        (
            2,
            vec![0, 10, 20, 30],
            vec![0, 10, 0, 20, 0, 30],
            [10, 20, 30, 255],
        ),
        (3, vec![0, 0], vec![0], [10, 20, 30, 255]),
    ] {
        for length in [0, 1, 2, 3, 5, 6, 7, 257] {
            if length == valid.len() {
                continue;
            }
            for recover in [false, true] {
                let mut bytes = header(8, color);
                if color == 3 {
                    chunk(&mut bytes, b"PLTE", &[10, 20, 30]);
                }
                let mut invalid = valid.clone();
                invalid.resize(length, 0);
                chunk(&mut bytes, b"tRNS", &invalid);
                if recover {
                    chunk(&mut bytes, b"tRNS", &valid);
                }
                data(&mut bytes, &raw);
                let mut expected = opaque;
                if recover {
                    expected[3] = 0;
                }
                assert_eq!(
                    png::decode(&bytes, 4096).unwrap().pixels,
                    [expected],
                    "color {color}, length {length}, recover {recover}"
                );
                assert_eq!(
                    Png::read(&bytes, |_| Ok(())).unwrap().transparency,
                    recover.then_some(valid.as_slice())
                );
            }
        }
    }
}

#[test]
fn palette_transparency_cannot_precede_the_palette() {
    for recover in [false, true] {
        let mut bytes = header(8, 3);
        chunk(&mut bytes, b"tRNS", &[0]);
        chunk(&mut bytes, b"PLTE", &[10, 20, 30]);
        if recover {
            chunk(&mut bytes, b"tRNS", &[128]);
        }
        data(&mut bytes, &[0, 0]);
        assert_eq!(
            png::decode(&bytes, 4096).unwrap().pixels,
            [[10, 20, 30, if recover { 128 } else { 255 }]]
        );
    }
}

#[test]
fn alpha_images_ignore_transparency_chunks() {
    for color in [4, 6] {
        let mut bytes = header(8, color);
        chunk(&mut bytes, b"tRNS", &[0, 10, 0, 10, 0, 10]);
        data(
            &mut bytes,
            if color == 4 {
                &[0, 10, 128]
            } else {
                &[0, 10, 10, 10, 128]
            },
        );
        assert_eq!(
            png::decode(&bytes, 4096).unwrap().pixels,
            [[10, 10, 10, 128]]
        );
        assert!(
            Png::read(&bytes, |_| Ok(()))
                .unwrap()
                .transparency
                .is_none()
        );
    }
}

#[test]
fn valid_transparency_uses_full_samples_at_every_supported_depth() {
    for depth in [1, 2, 4, 8, 16] {
        let key: u16 = if depth == 16 { 0x1234 } else { 1 };
        for matches in [false, true] {
            let sample = if matches { key } else { key ^ 1 };
            let mut bytes = header(depth, 0);
            chunk(&mut bytes, b"tRNS", &key.to_be_bytes());
            let mut raw = vec![0];
            if depth == 16 {
                raw.extend_from_slice(&sample.to_be_bytes());
            } else {
                raw.push((sample as u8) << (8 - depth));
            }
            data(&mut bytes, &raw);
            let gray = if depth == 16 {
                (sample >> 8) as u8
            } else {
                (sample * 255 / ((1 << depth) - 1)) as u8
            };
            assert_eq!(
                png::decode(&bytes, 4096).unwrap().pixels,
                [[gray, gray, gray, if matches { 0 } else { 255 }]]
            );
        }
    }
    for depth in [8, 16] {
        let key: [u16; 3] = if depth == 16 {
            [0x1234, 0x3456, 0x5678]
        } else {
            [18, 52, 86]
        };
        for matches in [false, true] {
            let mut bytes = header(depth, 2);
            chunk(
                &mut bytes,
                b"tRNS",
                &key.into_iter()
                    .flat_map(u16::to_be_bytes)
                    .collect::<Vec<_>>(),
            );
            let mut samples = key;
            if !matches {
                samples[2] ^= 1;
            }
            let mut raw = vec![0];
            if depth == 16 {
                raw.extend(samples.into_iter().flat_map(u16::to_be_bytes));
            } else {
                raw.extend(samples.map(|sample| sample as u8));
            }
            data(&mut bytes, &raw);
            let rgb = samples.map(|sample| {
                if depth == 16 {
                    (sample >> 8) as u8
                } else {
                    sample as u8
                }
            });
            assert_eq!(
                png::decode(&bytes, 4096).unwrap().pixels,
                [[rgb[0], rgb[1], rgb[2], if matches { 0 } else { 255 }]]
            );
        }
    }
}

#[test]
fn corrupt_transparency_crc_does_not_replace_or_block_a_valid_table() {
    for valid_first in [false, true] {
        let mut bytes = header(8, 0);
        if valid_first {
            chunk(&mut bytes, b"tRNS", &[0, 10]);
        }
        chunk(&mut bytes, b"tRNS", &[0, 20]);
        *bytes.last_mut().unwrap() ^= 1;
        if !valid_first {
            chunk(&mut bytes, b"tRNS", &[0, 10]);
        }
        data(&mut bytes, &[0, 10]);
        assert_eq!(png::decode(&bytes, 4096).unwrap().pixels, [[10, 10, 10, 0]]);
    }
}
