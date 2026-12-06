use terminal_png_rust::png::{deflate, encode};

fn chunk(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut bytes = (data.len() as u32).to_be_bytes().to_vec();
    bytes.extend_from_slice(name);
    bytes.extend_from_slice(data);
    let crc = terminal_png_rust::png::crc32(&bytes[4..]);
    bytes.extend_from_slice(&crc.to_be_bytes());
    bytes
}

#[test]
fn png_requires_one_leading_thirteen_byte_header() {
    let source = encode(3, 1, &[70; 12]).unwrap();
    let header = &source[8..33];
    let text = chunk(b"tEXt", b"Title\0Sample");
    let valid = [&source[..33], &text, &source[33..]].concat();
    assert!(terminal_png_rust::png::decode(&valid, 1024).is_ok());
    let mut swapped = source[16..29].to_vec();
    swapped[..4].copy_from_slice(&1_u32.to_be_bytes());
    swapped[4..8].copy_from_slice(&3_u32.to_be_bytes());
    let swapped = chunk(b"IHDR", &swapped);
    let short = chunk(b"IHDR", &source[16..28]);
    let long = chunk(b"IHDR", &[&source[16..29], &[0]].concat());
    for (name, invalid) in [
        ("duplicate", [&source[..33], header, &source[33..]].concat()),
        (
            "conflicting dimensions",
            [&source[..33], &swapped, &source[33..]].concat(),
        ),
        (
            "late header",
            [
                &source[..source.len() - 12],
                header,
                &source[source.len() - 12..],
            ]
            .concat(),
        ),
        (
            "ancillary first",
            [&source[..8], &text, &source[8..]].concat(),
        ),
        ("missing header", [&source[..8], &source[33..]].concat()),
        (
            "short header",
            [&source[..8], &short, &source[33..]].concat(),
        ),
        ("long header", [&source[..8], &long, &source[33..]].concat()),
    ] {
        assert!(
            terminal_png_rust::image_header::Png::read(&invalid, |_| Ok(())).is_err(),
            "{name}: header reader accepted invalid structure"
        );
        assert!(
            terminal_png_rust::png::decode(&invalid, 1024).is_err(),
            "{name}: decoder accepted invalid structure"
        );
    }
}

#[test]
fn png_idat_boundaries_preserve_pixels_limits_and_checksums() {
    let mut pixels = vec![0; 257 * 257 * 4];
    let mut seed = 12345u32;
    for byte in &mut pixels {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        *byte = seed as u8;
    }
    let source = encode(257, 257, &pixels).unwrap();
    assert_eq!(&source[37..41], b"IDAT");
    let idat = &source[41..source.len() - 16];
    assert!(idat.len() > 65537);
    for split in [
        0,
        1,
        2,
        65535,
        65536,
        65537,
        idat.len() - 4,
        idat.len() - 1,
        idat.len(),
    ] {
        let assemble = |data: &[u8]| {
            [
                &source[..33],
                &chunk(b"IDAT", &data[..split]),
                &chunk(b"IDAT", &data[split..]),
                &source[source.len() - 12..],
            ]
            .concat()
        };
        let mut png = assemble(idat);
        let decoded = terminal_png_rust::png::decode(&png, 2 * pixels.len()).unwrap();
        assert_eq!(decoded.pixels.as_flattened(), pixels, "split {split}");
        assert_eq!(
            terminal_png_rust::png::decode(&png, idat.len() - 1).unwrap_err(),
            "image exceeds memory budget"
        );
        // Reject corruption in a later IDAT, even after the first was borrowed.
        let second_crc = 33 + split + 12 + idat.len() - split + 8;
        png[second_crc] ^= 1;
        assert_eq!(
            terminal_png_rust::png::decode(&png, 2 * pixels.len()).unwrap_err(),
            "PNG critical chunk CRC mismatch"
        );
        let mut bad_adler = idat.to_vec();
        *bad_adler.last_mut().unwrap() ^= 1;
        assert_eq!(
            terminal_png_rust::png::decode(&assemble(&bad_adler), 2 * pixels.len()).unwrap_err(),
            "incorrect data check"
        );
    }
}

#[test]
fn png_checksums_match_zlib_at_cooperative_chunk_boundaries() {
    use terminal_png_rust::png::{adler32, crc32};
    assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
    assert_eq!(adler32(b"Wikipedia"), 0x11e6_0398);
    // Independent Python zlib vectors, including Adler's maximal-byte overflow boundary.
    for (length, crc, adler) in [
        (0, 0, 1),
        (4095, 0x8fef_3808, 0x9070_efe3),
        (4096, 0xf154_670a, 0x8161_f0e2),
        (4097, 0x1f24_bd79, 0x7351_f1e1),
        (5551, 0x6d25_341f, 0x5603_9a8d),
        (5552, 0x7265_28c1, 0xf18f_9b8c),
        (5553, 0x1311_970e, 0x8e29_9c8b),
        (65537, 0x6eba_c7e9, 0x8788_0ff1),
    ] {
        let bytes = vec![255; length];
        assert_eq!(crc32(&bytes), crc, "CRC32 length {length}");
        assert_eq!(adler32(&bytes), adler, "Adler32 length {length}");
    }
}

#[test]
fn rgba_png_has_chunks_and_bounded_output() {
    let png = encode(2, 1, &[255, 0, 0, 255, 0, 255, 0, 255]).unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(&png[12..16], b"IHDR");
    assert_eq!(&png[16..20], &2_u32.to_be_bytes());
    assert!(png.windows(4).any(|v| v == b"IDAT"));
    assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");
    assert!(encode(0, 1, &[]).is_err());
    assert!(encode(2, 2, &[0; 4]).is_err());
    assert!(encode(u32::MAX, u32::MAX, &[]).is_err());
}
#[test]
fn deflate_compresses_repeated_pixels() {
    let input = vec![42; 65536];
    let compressed = deflate(&input);
    assert_eq!(compressed[0], 0x78);
    assert!(compressed.len() < 1024);
}

#[test]
fn deflate_preserves_incompressible_bytes_across_work_buffers() {
    for length in [4095, 4096, 4097, 65536, 131073] {
        let mut seed = 123u32;
        let input: Vec<u8> = (0..length)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                seed as u8
            })
            .collect();
        let encoded = deflate(&input);
        let (decoded, consumed) =
            terminal_png_rust::inflate::inflate_raw_bounded(&encoded[2..], length).unwrap();
        assert_eq!(decoded, input);
        assert_eq!(consumed + 6, encoded.len());
    }
}
