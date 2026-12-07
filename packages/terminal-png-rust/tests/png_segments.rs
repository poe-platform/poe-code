use terminal_png_rust::png;

fn chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    out.extend_from_slice(&png::crc32(&out[start..]).to_be_bytes());
}

fn split(source: &[u8], pieces: &[&[u8]]) -> Vec<u8> {
    let mut out = source[..33].to_vec();
    chunk(&mut out, b"IDAT", &[]);
    for part in pieces {
        chunk(&mut out, b"IDAT", part);
        chunk(&mut out, b"IDAT", &[]);
    }
    chunk(&mut out, b"IEND", &[]);
    out
}

#[test]
fn image_data_can_split_inside_headers_codes_and_checksums() {
    let rgba: Vec<u8> = (0..24).map(|i| (i * 71) as u8).collect();
    let encoded = png::encode(3, 2, &rgba).unwrap();
    let data = &encoded[41..encoded.len() - 16];
    for cut in 0..=data.len() {
        let bytes = split(&encoded, &[&data[..cut], &data[cut..]]);
        let decoded = png::decode(&bytes, 1024).unwrap();
        assert_eq!(decoded.pixels.as_flattened(), rgba, "split at {cut}");
    }
    let mut bad = data.to_vec();
    *bad.last_mut().unwrap() ^= 1;
    assert_eq!(
        png::decode(&split(&encoded, &bad.chunks(1).collect::<Vec<_>>()), 1024).err(),
        Some("incorrect data check")
    );
    // Image data after IEND cannot complete an earlier truncated stream.
    let mut ended = split(&encoded, &[&data[..2]]);
    chunk(&mut ended, b"IDAT", &data[2..]);
    assert!(png::decode(&ended, 1024).is_err());
    for length in 0..data.len() {
        let shortened = split(&encoded, &data[..length].chunks(1).collect::<Vec<_>>());
        assert!(png::decode(&shortened, 1024).is_err(), "length {length}");
    }
}

#[test]
fn streamed_input_and_output_cross_the_decoder_workspace_boundary() {
    let mut seed = 12345u32;
    let rgba: Vec<u8> = (0..257 * 65 * 4)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as u8
        })
        .collect();
    let encoded = png::encode(257, 65, &rgba).unwrap();
    let data = &encoded[41..encoded.len() - 16];
    for size in [1, 2, 3, 7, 4095, 4096, 65535, 65536, 65537] {
        let pieces = data.chunks(size).collect::<Vec<_>>();
        let bytes = split(&encoded, &pieces);
        let decoded = png::decode(&bytes, 8 * 1024 * 1024).unwrap();
        assert_eq!(decoded.pixels.as_flattened(), rgba, "piece size {size}");
    }
}

#[test]
fn unknown_critical_chunks_cannot_be_silently_discarded() {
    let rgba = [10, 20, 30, 255, 40, 50, 60, 255];
    let encoded = png::encode(2, 1, &rgba).unwrap();
    for offset in [33, encoded.len() - 12] {
        for name in [b"ABCD", b"aBCD"] {
            let mut bytes = encoded[..offset].to_vec();
            chunk(&mut bytes, name, b"extension");
            bytes.extend_from_slice(&encoded[offset..]);
            if name[0].is_ascii_uppercase() {
                assert_eq!(
                    png::decode(&bytes, 1024).err(),
                    Some("Unsupported PNG critical chunk"),
                    "chunk at {offset}",
                );
                assert!(terminal_png_rust::image_header::Png::read(&bytes, |_| Ok(())).is_err());
            } else {
                assert_eq!(
                    png::decode(&bytes, 1024).unwrap().pixels.as_flattened(),
                    rgba
                );
            }
        }
    }
}

#[test]
fn ancillary_chunks_end_the_consecutive_image_data_stream() {
    let rgba = [10, 20, 30, 255, 40, 50, 60, 255];
    let encoded = png::encode(2, 1, &rgba).unwrap();
    let compressed = &encoded[41..encoded.len() - 16];
    for name in [b"tEXt", b"aBCD", b"tRNS"] {
        for bad_crc in [false, true] {
            for cut in 0..compressed.len() {
                let mut bytes = encoded[..33].to_vec();
                chunk(&mut bytes, b"IDAT", &compressed[..cut]);
                chunk(&mut bytes, name, b"Comment\0split");
                if bad_crc {
                    *bytes.last_mut().unwrap() ^= 1;
                }
                chunk(&mut bytes, b"IDAT", &compressed[cut..]);
                chunk(&mut bytes, b"IEND", &[]);
                assert!(
                    png::decode(&bytes, 4096).is_err(),
                    "{name:?}, bad CRC {bad_crc}, split {cut}"
                );
                let mut observed = Vec::new();
                terminal_png_rust::image_header::Png::read(&bytes, |piece| {
                    observed.extend_from_slice(piece);
                    Ok(())
                })
                .unwrap();
                assert_eq!(observed, compressed[..cut]);
            }
        }
    }
}

#[test]
fn completed_images_ignore_late_data_but_keep_following_metadata() {
    let rgba = [10, 20, 30, 255, 40, 50, 60, 255];
    let encoded = png::encode(2, 1, &rgba).unwrap();
    let compressed = &encoded[41..encoded.len() - 16];
    for tail in [vec![], vec![0; 8192], compressed.to_vec()] {
        let mut bytes = encoded[..encoded.len() - 12].to_vec();
        chunk(&mut bytes, b"tEXt", b"Comment\0trailing");
        chunk(&mut bytes, b"IDAT", &tail);
        chunk(
            &mut bytes,
            b"eXIf",
            &[
                73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0,
                0,
            ],
        );
        chunk(&mut bytes, b"IEND", &[]);
        let image = png::decode(&bytes, 4096).unwrap();
        assert_eq!(image.pixels.as_flattened(), rgba);
        assert_eq!(image.orientation, Some(6));
        let mut observed = Vec::new();
        terminal_png_rust::image_header::Png::read(&bytes, |piece| {
            observed.extend_from_slice(piece);
            Ok(())
        })
        .unwrap();
        assert_eq!(observed, compressed);
    }
}
