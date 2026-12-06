use terminal_png_rust::{photo_metadata, png, tiff};

const SOURCE: &[u8] = include_bytes!("fixtures/extended-xmp.jpg");
const LIMIT: usize = 1024 * 1024;
const EXTENSION: &[u8] = b"http://ns.adobe.com/xmp/extension/\0";

fn xmp(metadata: &[u8]) -> &str {
    let word = |at| u32::from_le_bytes(metadata[at..at + 4].try_into().unwrap()) as usize;
    let start = word(4);
    let count = u16::from_le_bytes(metadata[start..start + 2].try_into().unwrap());
    for i in 0..usize::from(count) {
        let at = start + 2 + i * 12;
        if u16::from_le_bytes(metadata[at..at + 2].try_into().unwrap()) == 700 {
            return std::str::from_utf8(&metadata[word(at + 8)..word(at + 8) + word(at + 4)])
                .unwrap();
        }
    }
    panic!("missing XMP");
}

#[test]
fn extended_packets_merge_and_survive_all_export_formats() {
    // Python hashlib generated the reference GUID; the four pieces arrive out of order,
    // with the first piece before the standard packet and conflicting namespace aliases.
    let metadata = photo_metadata::read(SOURCE, LIMIT).unwrap();
    assert!(metadata.len() > 100_000);
    let xml = xmp(&metadata);
    assert!(xml.contains("Extended Café 🌅"));
    assert!(xml.contains("capture settings — "));
    assert!(xml.contains("image/jpeg"));
    assert!(xml.contains("urn:custom"));
    assert!(xml.contains("preserved"));
    assert!(!xml.contains("Old title"));
    assert!(!xml.contains("HasExtendedXMP"));
    assert!(photo_metadata::read(SOURCE, 65527).is_err());
    let png = png::encode(2, 3, &[11, 22, 33, 255].repeat(6)).unwrap();
    let tiff = tiff::encode_owned(2, 3, vec![[11, 22, 33, 255]; 6], 72, None, LIMIT).unwrap();
    for image in [png.as_slice(), tiff.as_slice(), SOURCE] {
        for gps in [true, false] {
            let output = photo_metadata::write(image, &metadata, gps, false, LIMIT).unwrap();
            let recovered = photo_metadata::read(&output, LIMIT).unwrap();
            let xml = xmp(&recovered);
            assert!(xml.contains("Extended Café 🌅"));
            assert_eq!(xml.matches("capture settings — ").count(), 6000);
            assert_eq!(xml.contains("GPSLatitude"), gps);
            assert_eq!(xml.contains("GPSLongitude"), gps);
            assert!(!xml.contains("HasExtendedXMP"));
            assert!(photo_metadata::write(image, &metadata, gps, false, output.len() - 1).is_err());
            if output.starts_with(b"\xff\xd8") {
                assert!(output.windows(EXTENSION.len()).any(|w| w == EXTENSION));
            }
        }
    }
}

#[test]
fn extended_packet_integrity_and_budgets_are_checked() {
    let header = SOURCE
        .windows(EXTENSION.len())
        .position(|w| w == EXTENSION)
        .unwrap()
        + EXTENSION.len();
    for offset in [header, header + 32, header + 36, header + 40] {
        let mut damaged = SOURCE.to_vec();
        damaged[offset] ^= 1;
        assert!(
            photo_metadata::read(&damaged, LIMIT).is_err(),
            "offset {offset}"
        );
    }
    let marker = header - EXTENSION.len() - 4;
    let end = marker
        + 2
        + usize::from(u16::from_be_bytes(
            SOURCE[marker + 2..marker + 4].try_into().unwrap(),
        ));
    let mut missing = SOURCE.to_vec();
    missing.drain(marker..end);
    assert!(photo_metadata::read(&missing, LIMIT).is_err());
    let mut duplicate = SOURCE.to_vec();
    duplicate.splice(end..end, SOURCE[marker..end].iter().copied());
    assert!(photo_metadata::read(&duplicate, LIMIT).is_err());
    let mut oversized = SOURCE.to_vec();
    oversized[header + 32..header + 36].copy_from_slice(&u32::MAX.to_be_bytes());
    assert!(photo_metadata::read(&oversized, LIMIT).is_err());
}

#[test]
fn large_xmp_is_bounded_and_owned_png_growth_reuses_storage() {
    let image = png::encode(2, 3, &[11, 22, 33, 255].repeat(6)).unwrap();
    for size in [900_000, LIMIT + 1] {
        let xml = format!("<m><caption>{}</caption></m>", "a".repeat(size));
        let mut text = b"XML:com.adobe.xmp\0\0\0\0\0".to_vec();
        text.extend(xml.as_bytes());
        let mut source = image[..33].to_vec();
        source.extend((text.len() as u32).to_be_bytes());
        source.extend(b"iTXt");
        source.extend(text);
        source.extend(png::crc32(&source[37..]).to_be_bytes());
        source.extend(&image[33..]);
        let result = photo_metadata::read(&source, LIMIT);
        if size > LIMIT {
            assert!(result.is_err());
            continue;
        }
        let metadata = result.unwrap();
        let mut owned = image.clone();
        owned.reserve_exact(metadata.len() * 2 + 256);
        let pointer = owned.as_ptr();
        let output = photo_metadata::write(owned, &metadata, true, false, 2 * LIMIT).unwrap();
        assert_eq!(output.as_ptr(), pointer);
        assert!(xmp(&photo_metadata::read(&output, LIMIT).unwrap()).contains(&"a".repeat(size)));
        assert!(photo_metadata::read(&source, size / 2).is_err());
    }
}
