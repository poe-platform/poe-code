use terminal_png_rust::png;
fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&png::crc32(&out[4..]).to_be_bytes());
    out
}

#[test]
fn png_sample_formats_match_shared_full_precision_vectors() {
    for line in include_str!("../../safe-bash-byte-codec-engine/tests/fixtures/png-pixels.txt")
        .lines()
        .filter(|line| !line.starts_with('#'))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let hex = |s: &str| -> Vec<u8> {
            if s == "-" {
                return Vec::new();
            }
            (0..s.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
                .collect()
        };
        let mut header = fields[2].parse::<u32>().unwrap().to_be_bytes().to_vec();
        header.extend(1u32.to_be_bytes());
        header.extend([
            fields[0].parse().unwrap(),
            fields[1].parse().unwrap(),
            0,
            0,
            0,
        ]);
        let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
        bytes.extend(chunk(b"IHDR", &header));
        if fields[4] != "-" {
            bytes.extend(chunk(b"PLTE", &hex(fields[4])));
        }
        if fields[5] != "-" {
            bytes.extend(chunk(b"tRNS", &hex(fields[5])));
        }
        let mut row = vec![0];
        row.extend(hex(fields[3]));
        bytes.extend(chunk(b"IDAT", &png::deflate(&row)));
        bytes.extend(chunk(b"IEND", &[]));
        let expected: Vec<_> = hex(fields[6]).into_iter().step_by(2).collect();
        let actual: Vec<_> = png::decode(&bytes, 65536)
            .unwrap()
            .pixels
            .into_iter()
            .flatten()
            .collect();
        assert_eq!(actual, expected, "{line}");
    }
}

#[test]
fn png_palette_indexes_must_name_a_complete_palette_entry() {
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    bytes.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 3, 0, 0, 0]));
    bytes.extend(chunk(b"PLTE", &[17, 34, 51]));
    bytes.extend(chunk(b"IDAT", &png::deflate(&[0, 1])));
    bytes.extend(chunk(b"IEND", &[]));
    assert_eq!(
        png::decode(&bytes, 1024).unwrap_err(),
        "PNG invalid colormap index"
    );
}
fn image(depth: u8, pixels: &[u8], extra: Vec<Vec<u8>>) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = 1_u32.to_be_bytes().repeat(2);
    ihdr.extend_from_slice(&[depth, 6, 0, 0, 0]);
    out.extend(chunk(b"IHDR", &ihdr));
    for c in extra {
        out.extend(c);
    }
    let mut data = vec![0];
    data.extend_from_slice(pixels);
    out.extend(chunk(b"IDAT", &png::deflate(&data)));
    out.extend(chunk(b"IEND", &[]));
    out
}
#[test]
fn linear_png_samples_convert_to_srgb_without_changing_alpha_or_raw_decode() {
    let bytes = image(
        8,
        &[64, 128, 192, 128],
        vec![chunk(b"gAMA", &100_000_u32.to_be_bytes())],
    );
    assert_eq!(
        png::decode(&bytes, 1024).unwrap().pixels[0],
        [64, 128, 192, 128]
    );
    assert_eq!(
        png::decode_srgb(&bytes, 1024).unwrap().pixels[0],
        [137, 188, 225, 128]
    );
}
#[test]
fn gamma_conversion_retains_sixteen_bit_precision_until_display_quantization() {
    let bytes = image(
        16,
        &[0, 128, 0, 255, 0, 1, 128, 0],
        vec![chunk(b"gAMA", &100_000_u32.to_be_bytes())],
    );
    assert_eq!(
        png::decode_srgb(&bytes, 128 * 1024).unwrap().pixels[0],
        [6, 13, 0, 128]
    );
}
#[test]
fn srgb_overrides_gamma_and_profile_errors_remain_explicit() {
    let bytes = image(
        8,
        &[64, 128, 192, 128],
        vec![
            chunk(b"gAMA", &100_000_u32.to_be_bytes()),
            chunk(b"sRGB", &[0]),
        ],
    );
    assert_eq!(
        png::decode_srgb(&bytes, 1024).unwrap().pixels[0],
        [64, 128, 192, 128]
    );
    let bytes = image(
        8,
        &[64, 128, 192, 128],
        vec![chunk(b"iCCP", b"profile\0\0compressed")],
    );
    assert!(
        png::decode_srgb(&bytes, 1024)
            .unwrap_err()
            .contains("profile")
    );
}
