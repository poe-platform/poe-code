use terminal_png_rust::{photo_metadata, png};
const CAMERA: &[u8] = include_bytes!("fixtures/exif-camera.jpg");

#[test]
fn camera_metadata_survives_normalized_pixels_without_original_previews() {
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    assert!(metadata.windows(14).any(|s| s == b"Example Camera"));
    assert!(metadata.windows(19).any(|s| s == b"2024:01:02 03:04:05"));
    assert!(!metadata.windows(6).any(|s| s == b"UNSAFE"));
    let pixels = png::encode(20, 30, &[29, 127, 203, 255].repeat(600)).unwrap();
    for gps in [false, true] {
        let output = photo_metadata::write(&pixels, &metadata, gps, false, 1 << 20).unwrap();
        assert_eq!(
            png::decode(&output, 1 << 20).unwrap().pixels,
            png::decode(&pixels, 1 << 20).unwrap().pixels
        );
        let header = terminal_png_rust::image_header::Png::read(&output, |_| Ok(())).unwrap();
        assert_eq!(header.orientation, Some(1));
        assert_eq!(header.density, 240);
        assert!(!output.windows(6).any(|s| s == b"UNSAFE"));
        assert!(photo_metadata::read(&output, 65527).unwrap().len() <= metadata.len() + 32);
    }
}

#[test]
fn metadata_is_bounded_and_malformed_offsets_do_not_panic() {
    assert!(photo_metadata::read(CAMERA, 8).is_err());
    for end in 0..CAMERA.len() {
        let _ = photo_metadata::read(&CAMERA[..end], 65527);
    }
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    let pixels = png::encode(1, 1, &[20, 40, 60, 255]).unwrap();
    assert!(photo_metadata::write(&pixels, &metadata, false, false, pixels.len()).is_err());
    for i in 0..metadata.len() {
        let mut damaged = metadata.clone();
        damaged[i] ^= 255;
        let _ = photo_metadata::write(&pixels, &damaged, false, false, 1 << 20);
    }
}

#[test]
fn png_physical_resolution_retains_fractional_dpi() {
    let pixels = png::encode(2, 3, &[21, 51, 81, 255].repeat(6)).unwrap();
    let mut physical = Vec::new();
    physical.extend(11831u32.to_be_bytes());
    physical.extend(9459u32.to_be_bytes());
    physical.push(1);
    let mut chunk = 9u32.to_be_bytes().to_vec();
    chunk.extend(b"pHYs");
    chunk.extend(&physical);
    chunk.extend(png::crc32(&chunk[4..]).to_be_bytes());
    let mut source = pixels[..33].to_vec();
    source.extend(chunk);
    source.extend(&pixels[33..]);
    let metadata = photo_metadata::read(&source, 65527).unwrap();
    let output = photo_metadata::write(&pixels, &metadata, false, false, 1 << 20).unwrap();
    let at = output.windows(4).position(|b| b == b"pHYs").unwrap();
    assert_eq!(&output[at + 4..at + 13], physical);
    let rotated = photo_metadata::write(&pixels, &metadata, false, true, 1 << 20).unwrap();
    let at = rotated.windows(4).position(|b| b == b"pHYs").unwrap();
    assert_eq!(
        u32::from_be_bytes(rotated[at + 4..at + 8].try_into().unwrap()),
        9459
    );
    assert_eq!(
        u32::from_be_bytes(rotated[at + 8..at + 12].try_into().unwrap()),
        11831
    );
}

#[test]
fn tiff_and_webp_sources_share_bounded_exif_without_thumbnail_data() {
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    let at = CAMERA.windows(6).position(|b| b == b"Exif\0\0").unwrap();
    let end = at - 2 + u16::from_be_bytes(CAMERA[at - 2..at].try_into().unwrap()) as usize;
    assert_eq!(
        photo_metadata::read(&CAMERA[at + 6..end], 65527).unwrap(),
        metadata
    );
    let mut webp = b"RIFF\0\0\0\0WEBPJUNK\x01\0\0\0x\0EXIF".to_vec();
    webp.extend((metadata.len() as u32).to_le_bytes());
    webp.extend(&metadata);
    let length = (webp.len() - 8) as u32;
    webp[4..8].copy_from_slice(&length.to_le_bytes());
    assert_eq!(photo_metadata::read(&webp, 65527).unwrap(), metadata);
    for end in 12..webp.len() {
        assert!(photo_metadata::read(&webp[..end], 65527).is_err());
    }
    let mut duplicate = webp.clone();
    duplicate.extend(b"EXIF");
    duplicate.extend((metadata.len() as u32).to_le_bytes());
    duplicate.extend(&metadata);
    let length = (duplicate.len() - 8) as u32;
    duplicate[4..8].copy_from_slice(&length.to_le_bytes());
    assert!(photo_metadata::read(&duplicate, 65527).is_err());
}

#[test]
fn metadata_replacement_accepts_an_exact_output_budget() {
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    let pixels = png::encode(2, 3, &[21, 51, 81, 255].repeat(6)).unwrap();
    for image in [&pixels[..], CAMERA] {
        let output = photo_metadata::write(image, &metadata, false, false, 1 << 20).unwrap();
        assert_eq!(
            photo_metadata::write(&output, &metadata, false, false, output.len()).unwrap(),
            output
        );
        assert!(photo_metadata::write(&output, &metadata, false, false, output.len() - 1).is_err());
    }
}
