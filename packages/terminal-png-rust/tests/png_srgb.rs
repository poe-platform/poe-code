use terminal_png_rust::png;
fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&png::crc32(&out[4..]).to_be_bytes());
    out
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
