use terminal_png_rust::{photo_metadata, png, tiff};

fn field(bytes: &[u8], tag: u16) -> &[u8] {
    assert!(bytes.starts_with(b"II*\0"));
    let word = |at| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    let start = word(4);
    let count = u16::from_le_bytes(bytes[start..start + 2].try_into().unwrap());
    for i in 0..usize::from(count) {
        let at = start + 2 + i * 12;
        if u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap()) == tag {
            if tag == 700 {
                assert_eq!(
                    u16::from_le_bytes(bytes[at + 2..at + 4].try_into().unwrap()),
                    1,
                    "XMP must use TIFF BYTE storage"
                );
            }
            let length = word(at + 4);
            let offset = if length <= 4 { at + 8 } else { word(at + 8) };
            return &bytes[offset..offset + length];
        }
    }
    panic!("missing metadata tag {tag}");
}

fn xmp_jpeg(xml: &[u8]) -> Vec<u8> {
    let mut data = b"\xff\xd8\xff\xe1".to_vec();
    data.extend(((xml.len() + 31) as u16).to_be_bytes());
    data.extend(b"http://ns.adobe.com/xap/1.0/\0");
    data.extend(xml);
    data.extend(b"\xff\xd9");
    data
}

#[test]
fn xmp_namespaces_geometry_profiles_and_thumbnails_are_normalized() {
    let xml=br#"<?xpacket begin=""?><m xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:p="http://ns.adobe.com/tiff/1.0/" xmlns:e="http://ns.adobe.com/exif/1.0/" xmlns:x="http://ns.adobe.com/xap/1.0/" xmlns:ps="http://ns.adobe.com/photoshop/1.0/" xmlns:i="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"><r:RDF><r:Description p:Orientation="8" p:ImageWidth="90" p:XResolution="300/1" p:YResolution="240/1" e:GPSLatitude="51,30N" e:ColorSpace="65535" ps:ICCProfile="Display P3"><e:PixelXDimension r:resource="90"/><e:PixelYDimension>70</e:PixelYDimension><p:ImageLength>70</p:ImageLength><e:GPSLongitude>0,7W</e:GPSLongitude><i:GPSLatitude>51.5</i:GPSLatitude><x:Thumbnails><r:Alt>OLD-THUMBNAIL</r:Alt></x:Thumbnails><caption><![CDATA[Harbor & <moon>]]></caption><e:GPSLatitude xmlns:e="urn:custom">CUSTOM-FIELD</e:GPSLatitude><alias xmlns="http://ns.adobe.com/tiff/1.0/"><Orientation>6</Orientation></alias><ps:ICCProfile xmlns:ps="urn:private">Custom profile label</ps:ICCProfile></r:Description></r:RDF></m><?xpacket end="w"?>"#;
    let metadata = photo_metadata::read(&xmp_jpeg(xml), 65527).unwrap();
    let image = png::encode(2, 3, &[20, 40, 60, 255].repeat(6)).unwrap();
    let output = photo_metadata::write(&image, &metadata, false, true, 1 << 20).unwrap();
    let recovered = photo_metadata::read(&output, 65527).unwrap();
    let xmp = std::str::from_utf8(field(&recovered, 700)).unwrap();
    for expected in [
        "p:Orientation=\"1\"",
        "p:ImageWidth=\"2\"",
        "p:YResolution=\"300/1\"",
        "p:XResolution=\"240/1\"",
        "<e:PixelXDimension>2</e:PixelXDimension>",
        "<e:PixelYDimension>3</e:PixelYDimension>",
        "<p:ImageLength>3</p:ImageLength>",
        "<Orientation>1</Orientation>",
        "ps:ICCProfile=\"sRGB\"",
        "Harbor &amp; &lt;moon&gt;",
        "CUSTOM-FIELD",
        "Custom profile label",
    ] {
        assert!(xmp.contains(expected), "missing {expected} in {xmp}");
    }
    for forbidden in [
        "51,30N",
        "0,7W",
        ">51.5<",
        "OLD-THUMBNAIL",
        "Display P3",
        "r:resource",
    ] {
        assert!(!xmp.contains(forbidden), "retained {forbidden}");
    }
}

#[test]
fn compressed_png_xmp_and_utf16_packets_roundtrip() {
    let xml = "<m xmlns:e=\"http://ns.adobe.com/exif/1.0/\" e:GPSLatitude=\"51,30N\"><title>Café 🌅</title></m>";
    let utf8 = xml.as_bytes().to_vec();
    let mut little = vec![255, 254];
    little.extend(xml.encode_utf16().flat_map(u16::to_le_bytes));
    let mut big = vec![254, 255];
    big.extend(xml.encode_utf16().flat_map(u16::to_be_bytes));
    for bytes in [utf8, little, big] {
        let compressed = png::deflate(&bytes);
        let image = png::encode(1, 1, &[1, 2, 3, 255]).unwrap();
        let mut data = b"XML:com.adobe.xmp\0\x01\0en\0Translated keyword\0".to_vec();
        data.extend(compressed);
        let mut chunk = (data.len() as u32).to_be_bytes().to_vec();
        chunk.extend(b"iTXt");
        chunk.extend(data);
        chunk.extend(png::crc32(&chunk[4..]).to_be_bytes());
        let mut source = image[..33].to_vec();
        source.extend(chunk);
        source.extend(&image[33..]);
        let metadata = photo_metadata::read(&source, 65527).unwrap();
        let xmp = std::str::from_utf8(field(&metadata, 700)).unwrap();
        assert!(xmp.contains("Café 🌅"));
        assert!(photo_metadata::read(&source, 32).is_err());
    }
}

#[test]
fn malformed_packets_and_undeclared_namespace_prefixes_are_rejected() {
    for xml in [
        "<m><a></m>",
        "<!DOCTYPE m SYSTEM 'file:///private'><m/>",
        "<m e:GPSLatitude='51'/>",
        "<m xmlns:e='urn:e' xmlns:f='urn:e' e:a='1' f:a='2'/>",
        "<m xmlns:xml='urn:not-xml'/>",
    ] {
        assert!(
            photo_metadata::read(&xmp_jpeg(xml.as_bytes()), 65527).is_err(),
            "accepted {xml}"
        );
    }
    let source = include_bytes!("fixtures/iptc-only.jpg");
    let marker = source
        .windows(14)
        .position(|b| b == b"Photoshop 3.0\0")
        .unwrap();
    let mut broken = source.to_vec();
    broken[marker + 22..marker + 26].copy_from_slice(&u32::MAX.to_be_bytes());
    assert!(photo_metadata::read(&broken, 65527).is_err());
    let mut broken = source.to_vec();
    broken[marker + 26] = 0;
    assert!(photo_metadata::read(&broken, 65527).is_err());
}

#[test]
fn xmp_descriptions_and_gps_survive_all_export_containers() {
    let png = png::encode(2, 3, &[20, 40, 60, 255].repeat(6)).unwrap();
    let tiff = tiff::encode_owned(2, 3, vec![[20, 40, 60, 255]; 6], 72, None, 1 << 20).unwrap();
    for source in [
        include_bytes!("fixtures/xmp-only.jpg").as_slice(),
        include_bytes!("fixtures/xmp-only.png").as_slice(),
        include_bytes!("fixtures/xmp-only.tiff").as_slice(),
        include_bytes!("fixtures/xmp-only.webp").as_slice(),
        include_bytes!("fixtures/photo-packets.jpg").as_slice(),
    ] {
        let metadata = photo_metadata::read(source, 65527).unwrap();
        assert!(
            std::str::from_utf8(field(&metadata, 700))
                .unwrap()
                .contains("Evening harbor")
        );
        for image in [
            png.as_slice(),
            include_bytes!("fixtures/xmp-only.jpg"),
            tiff.as_slice(),
        ] {
            for gps in [false, true] {
                let output = photo_metadata::write(image, &metadata, gps, false, 1 << 20).unwrap();
                let recovered = photo_metadata::read(&output, 65527).unwrap();
                let xmp = std::str::from_utf8(field(&recovered, 700)).unwrap();
                assert!(xmp.contains("Evening harbor"));
                assert_eq!(xmp.contains("GPSLatitude"), gps);
                assert_eq!(xmp.contains("GPSLongitude"), gps);
                if output.starts_with(b"\xff\xd8") {
                    assert!(
                        output
                            .windows(29)
                            .any(|s| s == b"http://ns.adobe.com/xap/1.0/\0")
                    );
                } else if output.starts_with(b"\x89PNG") {
                    assert!(output.windows(18).any(|s| s == b"XML:com.adobe.xmp\0"));
                }
            }
        }
    }
}

#[test]
fn big_endian_long_iptc_and_extended_record_lengths_preserve_packet_bytes() {
    let mut packet = b"\x1c\x02\x78\x80\x04\0\0\0\x05hello".to_vec();
    packet.extend(b"\x1c\x02\x83\0\x01L\x1c\x02\xca\0\x03old");
    let mut padded = packet.clone();
    while !padded.len().is_multiple_of(4) {
        padded.push(0);
    }
    let mut tiff = b"MM\0*\0\0\0\x08\0\x01".to_vec();
    tiff.extend(33723u16.to_be_bytes());
    tiff.extend(4u16.to_be_bytes());
    tiff.extend(((padded.len() / 4) as u32).to_be_bytes());
    tiff.extend(26u32.to_be_bytes());
    tiff.extend([0; 4]);
    tiff.extend(padded);
    let metadata = photo_metadata::read(&tiff, 65527).unwrap();
    assert_eq!(field(&metadata, 33723), packet);
    let png = png::encode(2, 3, &[1, 2, 3, 255].repeat(6)).unwrap();
    let output = photo_metadata::write(&png, &metadata, true, false, 1 << 20).unwrap();
    let recovered = photo_metadata::read(&output, 65527).unwrap();
    assert_eq!(
        field(&recovered, 33723),
        b"\x1c\x02\x78\x80\x04\0\0\0\x05hello\x1c\x02\x83\0\x01P"
    );
}

#[test]
fn normalized_packets_fit_the_same_budget_and_owned_png_allocation() {
    let image = png::encode(2, 3, &[1, 2, 3, 255].repeat(6)).unwrap();
    let mut successful = 0;
    for length in [1, 100, 32000, 65000, 65400, 65480] {
        let xml = format!("<m><caption>{}</caption></m>", "a".repeat(length));
        let source = xmp_jpeg(xml.as_bytes());
        let Ok(metadata) = photo_metadata::read(&source, 65527) else {
            continue;
        };
        let mut owned = image.clone();
        owned.reserve_exact(131310);
        let pointer = owned.as_ptr();
        if let Ok(output) = photo_metadata::write(owned, &metadata, true, false, 1 << 20) {
            successful += 1;
            assert_eq!(output.as_ptr(), pointer);
            assert!(photo_metadata::read(&output, 1024 * 1024).is_ok());
            assert_eq!(
                photo_metadata::write(&output, &metadata, true, false, output.len()).unwrap(),
                output
            );
            assert!(
                photo_metadata::write(&output, &metadata, true, false, output.len() - 1).is_err()
            );
        }
    }
    assert!(
        successful >= 4,
        "ordinary and near-limit packets must roundtrip"
    );
}

#[test]
fn iptc_captions_keywords_and_authors_survive_exports() {
    let source = include_bytes!("fixtures/iptc-only.jpg");
    let metadata = photo_metadata::read(source, 65527).unwrap();
    let original = field(&metadata, 33723);
    assert!(original.windows(14).any(|s| s == b"Evening harbor"));
    let png = png::encode(2, 3, &[20, 40, 60, 255].repeat(6)).unwrap();
    let tiff = tiff::encode_owned(2, 3, vec![[20, 40, 60, 255]; 6], 72, None, 1 << 20).unwrap();
    for image in [png.as_slice(), source.as_slice(), tiff.as_slice()] {
        for gps in [false, true] {
            let output = photo_metadata::write(image, &metadata, gps, false, 1 << 20).unwrap();
            assert_eq!(
                field(&photo_metadata::read(&output, 65527).unwrap(), 33723),
                original
            );
            if output.starts_with(b"\xff\xd8") {
                assert!(output.windows(14).any(|s| s == b"Photoshop 3.0\0"));
            } else if output.starts_with(b"\x89PNG") {
                assert!(output.windows(22).any(|s| s == b"Raw profile type iptc\0"));
            }
        }
    }
}

#[test]
fn xmp_format_describes_the_export_container_without_changing_custom_fields() {
    let png = png::encode(2, 3, &[20, 40, 60, 255].repeat(6)).unwrap();
    let tiff = tiff::encode_owned(2, 3, vec![[20, 40, 60, 255]; 6], 72, None, 1 << 20).unwrap();
    let jpeg = include_bytes!("fixtures/xmp-only.jpg");
    for property in ["d:format=\"image/jpeg\"", ""] {
        let xml = format!(
            "<m xmlns:d=\"http://purl.org/dc/elements/1.1/\" xmlns:c=\"urn:custom\" c:format=\"original\" {property}><d:format>image/jpeg</d:format><c:title>Preserved</c:title></m>"
        );
        let metadata = photo_metadata::read(&xmp_jpeg(xml.as_bytes()), 65527).unwrap();
        assert!(
            std::str::from_utf8(field(&metadata, 700))
                .unwrap()
                .contains("image/jpeg")
        );
        for (image, expected) in [
            (png.as_slice(), "image/png"),
            (jpeg.as_slice(), "image/jpeg"),
            (tiff.as_slice(), "image/tiff"),
        ] {
            let output = photo_metadata::write(image, &metadata, true, false, 1 << 20).unwrap();
            let read = photo_metadata::read(&output, 65527).unwrap();
            let xml = std::str::from_utf8(field(&read, 700)).unwrap();
            assert!(
                xml.contains(&format!("<d:format>{expected}</d:format>")),
                "{xml}"
            );
            if !property.is_empty() {
                assert!(xml.contains(&format!("d:format=\"{expected}\"")), "{xml}");
            }
            assert!(xml.contains("c:format=\"original\""));
            assert!(xml.contains("<c:title>Preserved</c:title>"));
        }
    }
}
