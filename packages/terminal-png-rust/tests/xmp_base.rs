use terminal_png_rust::photo_metadata;
const RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const NOTE: &str = "http://ns.adobe.com/xmp/note/";

fn jpeg(standard: &str, extended: Option<&str>) -> Vec<u8> {
    let mut output = b"\xff\xd8".to_vec();
    let mut append = |data: &[u8]| {
        output.extend(b"\xff\xe1");
        output.extend(((data.len() + 2) as u16).to_be_bytes());
        output.extend(data);
    };
    let guid = extended.map(|text| {
        safe_bash_checksum_engine::md5_bytes(text.as_bytes())
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<String>()
    });
    let mut primary = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
    primary.extend(
        standard
            .replace("GUID", guid.as_deref().unwrap_or(""))
            .as_bytes(),
    );
    append(&primary);
    if let Some(text) = extended {
        for (i, part) in text.as_bytes().chunks(60000).enumerate() {
            let mut data = b"http://ns.adobe.com/xmp/extension/\0".to_vec();
            data.extend(guid.as_ref().unwrap().as_bytes());
            data.extend((text.len() as u32).to_be_bytes());
            data.extend(((i * 60000) as u32).to_be_bytes());
            data.extend(part);
            append(&data);
        }
    }
    output.extend(b"\xff\xd9");
    output
}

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
fn nested_base_context_survives_extended_packet_merge() {
    let standard = format!(
        r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}"><r:Description r:about="" n:HasExtendedXMP="GUID"/></r:RDF>"#
    );
    let extended = format!(
        r#"<m:xmpmeta xmlns:m="adobe:ns:meta/" xml:base="https://photos.example/library/"><r:RDF xmlns:r="{RDF}" xmlns:p="urn:custom" xml:base="2026/"><r:Description r:about="" xml:base="../selected/"><p:link r:resource="photo.jpg"/></r:Description></r:RDF></m:xmpmeta>"#
    );
    let metadata = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20).unwrap();
    let xml = xmp(&metadata);
    assert!(
        xml.contains(r#"xml:base="https://photos.example/library/selected/""#),
        "{xml}"
    );
    assert!(xml.contains(r#"r:resource="photo.jpg""#));
}

#[test]
fn relative_subjects_only_override_the_same_resolved_resource() {
    for (base, about, replace) in [
        ("https://photos.example/other/", "image.jpg", false),
        ("https://photos.example/library/", "./image.jpg", true),
        (
            "https://photos.example/other/",
            "../library/image.jpg",
            true,
        ),
    ] {
        let standard = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}" xmlns:p="urn:custom" xml:base="https://photos.example/library/"><r:Description r:about="image.jpg" n:HasExtendedXMP="GUID" p:title="original"/></r:RDF>"#
        );
        let extended = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:p="urn:custom" xml:base="{base}"><r:Description r:about="{about}" p:title="updated"/></r:RDF>"#
        );
        let metadata = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20).unwrap();
        let xml = xmp(&metadata);
        assert_eq!(xml.contains("original"), !replace, "{xml}");
        assert!(xml.contains("updated"));
    }
}

#[test]
fn inherited_base_expansion_stays_within_the_metadata_budget() {
    let standard = format!(
        r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}"><r:Description r:about="" n:HasExtendedXMP="GUID"/></r:RDF>"#
    );
    for count in [4, 64] {
        let base = format!("https://photos.example/{}/", "a".repeat(32768));
        let descriptions = (0..count)
            .map(|i| format!(r#"<r:Description r:about="photo-{i}" p:title="retained"/>"#))
            .collect::<String>();
        let extended = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:p="urn:custom" xml:base="{base}">{descriptions}</r:RDF>"#
        );
        let result = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20);
        if count == 4 {
            assert_eq!(xmp(&result.unwrap()).matches("retained").count(), count);
        } else {
            assert!(result.is_err());
        }
    }
}
