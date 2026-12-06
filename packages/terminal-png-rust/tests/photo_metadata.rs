use terminal_png_rust::{photo_metadata, png};
const CAMERA: &[u8] = include_bytes!("fixtures/exif-camera.jpg");

#[test]
fn windows_photo_descriptions_survive_metadata_reads_and_each_export() {
    // Pillow-generated JPEGs: XP fields are UTF-16LE bytes in both TIFF byte orders.
    // Cover an empty string, an inline value, non-Latin text and a surrogate pair.
    let expected = ["Café 🌅", "", "李明", "travel; night", "森"];
    let inspect = |metadata: &[u8]| {
        assert!(metadata.starts_with(b"II*\0"));
        let u16_at = |at| u16::from_le_bytes(metadata[at..at + 2].try_into().unwrap());
        let u32_at = |at| u32::from_le_bytes(metadata[at..at + 4].try_into().unwrap()) as usize;
        let start = u32_at(4);
        for (index, text) in expected.iter().enumerate() {
            let at = (0..usize::from(u16_at(start)))
                .map(|i| start + 2 + i * 12)
                .find(|&at| usize::from(u16_at(at)) == 40091 + index)
                .expect("Windows photo field was discarded");
            assert_eq!(u16_at(at + 2), 1);
            let len = u32_at(at + 4);
            let offset = if len <= 4 { at + 8 } else { u32_at(at + 8) };
            let encoded: Vec<u8> = text
                .encode_utf16()
                .chain([0])
                .flat_map(u16::to_le_bytes)
                .collect();
            assert_eq!(&metadata[offset..offset + len], encoded);
        }
    };
    let png = png::encode(2, 3, &[21, 51, 81, 255].repeat(6)).unwrap();
    let tiff =
        terminal_png_rust::tiff::encode_owned(2, 3, vec![[21, 51, 81, 255]; 6], 72, None, 1 << 20)
            .unwrap();
    for source in [
        include_bytes!("fixtures/exif-windows-little.jpg").as_slice(),
        include_bytes!("fixtures/exif-windows-big.jpg").as_slice(),
    ] {
        let metadata = photo_metadata::read(source, 65527).unwrap();
        inspect(&metadata);
        for image in [png.as_slice(), CAMERA, tiff.as_slice()] {
            for gps in [false, true] {
                let output = photo_metadata::write(image, &metadata, gps, false, 1 << 20).unwrap();
                inspect(&photo_metadata::read(&output, 65527).unwrap());
            }
        }
        // Newly admitted strings must still obey the shared metadata budget.
        assert!(photo_metadata::read(source, 40).is_err());
    }
}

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
        assert_eq!(
            photo_metadata::write(pixels.clone(), &damaged, false, false, 1 << 20),
            photo_metadata::write(&pixels, &damaged, false, false, 1 << 20)
        );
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

#[test]
fn png_metadata_reuses_owned_storage() {
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    let image = png::encode(257, 129, &[21, 51, 81, 127].repeat(257 * 129)).unwrap();
    for gps in [false, true] {
        for swap in [false, true] {
            let expected = photo_metadata::write(&image, &metadata, gps, swap, 1 << 20).unwrap();
            // Both initial insertion and replacement retain the supplied allocation.
            for source in [&image, &expected] {
                let mut owned = source.clone();
                owned.reserve_exact(65527);
                let pointer = owned.as_ptr();
                let actual = photo_metadata::write(owned, &metadata, gps, swap, 1 << 20).unwrap();
                assert_eq!(
                    actual.as_ptr(),
                    pointer,
                    "PNG metadata copied the image allocation"
                );
                assert_eq!(actual, expected);
            }
        }
    }
}

#[test]
fn png_metadata_compacts_old_chunks_before_and_after_pixels() {
    let chunk = |tag: &[u8; 4], bytes: &[u8]| {
        let mut output = (bytes.len() as u32).to_be_bytes().to_vec();
        output.extend(tag);
        output.extend(bytes);
        output.extend(png::crc32(&output[4..]).to_be_bytes());
        output
    };
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    let image = png::encode(7, 9, &[21, 51, 81, 127].repeat(63)).unwrap();
    let text = chunk(b"tEXt", b"Comment\0Preserved");
    let mut clean = image[..33].to_vec();
    clean.extend(&text);
    clean.extend(&image[33..]);
    let expected = photo_metadata::write(&clean, &metadata, true, false, 1 << 20).unwrap();
    for size in [0, 1, 17, 4096] {
        let mut source = image[..33].to_vec();
        source.extend(chunk(b"eXIf", &vec![0; size]));
        source.extend(&text);
        source.extend(chunk(b"pHYs", &[0; 9]));
        source.extend(&image[33..image.len() - 12]);
        source.extend(chunk(b"eXIf", &vec![0; size]));
        source.extend(chunk(b"pHYs", &[0; 9]));
        source.extend(&image[image.len() - 12..]);
        source.extend(b"trailing bytes after IEND");
        let limit = source.len().max(expected.len());
        assert_eq!(
            photo_metadata::write(&source, &metadata, true, false, limit).unwrap(),
            expected
        );
        source.reserve_exact(65527);
        let pointer = source.as_ptr();
        let output = photo_metadata::write(source, &metadata, true, false, limit).unwrap();
        assert_eq!(output.as_ptr(), pointer);
        assert_eq!(output, expected);
    }
    for end in 0..image.len() {
        assert!(
            photo_metadata::write(image[..end].to_vec(), &metadata, true, false, 1 << 20).is_err()
        );
    }
    let mut duplicate_header = image[..33].to_vec();
    duplicate_header.extend(&image[8..]);
    assert!(photo_metadata::write(duplicate_header, &metadata, true, false, 1 << 20).is_err());
    let mut overflow = image;
    overflow[33..37].copy_from_slice(&u32::MAX.to_be_bytes());
    assert!(photo_metadata::write(overflow, &metadata, true, false, 1 << 20).is_err());
}

#[test]
fn large_tiff_metadata_does_not_reserve_another_pixel_buffer() {
    let pixels: Vec<_> = (0..256 * 256)
        .flat_map(|i| [17, 89, 203, i as u8])
        .collect();
    let tags = [
        (256u16, 4u16, 1u32, 256u32),
        (257, 4, 1, 256),
        (258, 3, 4, 146),
        (259, 3, 1, 1),
        (262, 3, 1, 2),
        (273, 4, 1, 154),
        (277, 3, 1, 4),
        (278, 4, 1, 256),
        (279, 4, 1, pixels.len() as u32),
        (284, 3, 1, 1),
        (338, 3, 1, 2),
    ];
    let mut image = b"II*\0\x08\0\0\0".to_vec();
    image.extend((tags.len() as u16).to_le_bytes());
    for (tag, kind, count, value) in tags {
        image.extend(tag.to_le_bytes());
        image.extend(kind.to_le_bytes());
        image.extend(count.to_le_bytes());
        image.extend(value.to_le_bytes());
    }
    image.extend(0u32.to_le_bytes());
    for _ in 0..4 {
        image.extend(8u16.to_le_bytes());
    }
    image.extend(&pixels);
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    for odd in [false, true] {
        if odd {
            image.push(0);
        }
        for gps in [false, true] {
            let output =
                photo_metadata::write(&image, &metadata, gps, true, image.len() + 65527).unwrap();
            assert!(
                output.capacity() <= output.len() + 65527,
                "{}-byte TIFF retained {} bytes, odd={odd}",
                output.len(),
                output.capacity()
            );
            let decoded = terminal_png_rust::tiff::Tiff::parse(&output, 8 << 20)
                .unwrap()
                .decode()
                .unwrap();
            assert_eq!(decoded.pixels.as_flattened(), pixels);
            assert!(
                photo_metadata::read(&output, 65527)
                    .unwrap()
                    .windows(14)
                    .any(|s| s == b"Example Camera")
            );
            assert_eq!(
                photo_metadata::write(&image, &metadata, gps, true, output.len()).unwrap(),
                output
            );
            assert!(photo_metadata::write(&image, &metadata, gps, true, output.len() - 1).is_err());
            let mut owned = image.clone();
            owned.reserve_exact(65527);
            let pointer = owned.as_ptr();
            let attached =
                photo_metadata::write(owned, &metadata, gps, true, output.len()).unwrap();
            assert_eq!(
                attached.as_ptr(),
                pointer,
                "metadata copied the TIFF strip allocation"
            );
            assert_eq!(attached, output);
            assert!(
                photo_metadata::write(image.clone(), &metadata, gps, true, output.len() - 1)
                    .is_err()
            );
        }
    }
}

#[test]
fn owned_metadata_inputs_match_borrowed_png_jpeg_and_empty_outputs() {
    let metadata = photo_metadata::read(CAMERA, 65527).unwrap();
    let pixels = png::encode(2, 3, &[21, 51, 81, 127].repeat(6)).unwrap();
    for image in [pixels.as_slice(), CAMERA] {
        for gps in [false, true] {
            for swap_axes in [false, true] {
                let expected =
                    photo_metadata::write(image, &metadata, gps, swap_axes, 1 << 20).unwrap();
                assert_eq!(
                    photo_metadata::write(
                        image.to_vec(),
                        &metadata,
                        gps,
                        swap_axes,
                        expected.len().max(image.len())
                    )
                    .unwrap(),
                    expected
                );
                assert!(
                    photo_metadata::write(
                        image.to_vec(),
                        &metadata,
                        gps,
                        swap_axes,
                        expected.len() - 1
                    )
                    .is_err()
                );
            }
        }
        let owned = image.to_vec();
        let pointer = owned.as_ptr();
        let output = photo_metadata::write(owned, &[], true, false, image.len()).unwrap();
        assert_eq!(output.as_ptr(), pointer);
        assert_eq!(output, image);
    }
}
