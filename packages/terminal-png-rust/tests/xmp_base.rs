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

#[test]
fn distinct_node_ids_do_not_override_other_subjects() {
    let standard = format!(
        r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}" xmlns:p="urn:custom"><r:Description r:nodeID="original" n:HasExtendedXMP="GUID" p:title="retained"/><r:Description r:about="additional" p:title="resource"/></r:RDF>"#
    );
    let extended = format!(
        r#"<r:RDF xmlns:r="{RDF}" xmlns:p="urn:custom"><r:Description r:nodeID="additional" p:title="extended"/></r:RDF>"#
    );
    let metadata = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20).unwrap();
    let xml = xmp(&metadata);
    for value in ["retained", "resource", "extended"] {
        assert!(xml.contains(value), "{xml}");
    }
}

#[test]
fn colliding_node_ids_keep_packet_local_references() {
    let standard = format!(
        r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}" xmlns:p="urn:custom"><r:Description r:about="" n:HasExtendedXMP="GUID"><p:original r:nodeID="shared"/></r:Description><r:Description r:nodeID="shared" p:title="original"/><r:Description r:nodeID="xmp_0" p:title="reserved"/></r:RDF>"#
    );
    let extended = format!(
        r#"<q:RDF xmlns:q="{RDF}" xmlns:p="urn:custom"><q:Description q:about=""><p:extended q:nodeID="shared"/></q:Description><q:Description q:nodeID="shared" p:title="extended" p:nodeID="shared"><p:caption>{}</p:caption><p:custom xmlns:q="urn:custom" q:nodeID="shared"/></q:Description></q:RDF>"#,
        "a".repeat(70_000)
    );
    let metadata = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20).unwrap();
    let png = terminal_png_rust::png::encode(1, 1, &[10, 20, 30, 255]).unwrap();
    let tiff =
        terminal_png_rust::tiff::encode_owned(1, 1, vec![[10, 20, 30, 255]], 72, None, 1 << 20)
            .unwrap();
    let mut recovered = vec![metadata.clone()];
    for image in [
        png.as_slice(),
        tiff.as_slice(),
        include_bytes!("fixtures/xmp-only.jpg").as_slice(),
    ] {
        let output = photo_metadata::write(image, &metadata, true, false, 1 << 20).unwrap();
        recovered.push(photo_metadata::read(&output, 1 << 20).unwrap());
    }
    for metadata in recovered {
        let xml = xmp(&metadata);
        let doc = terminal_png_rust::xml::parse(xml).unwrap();
        let elements: Vec<_> = doc
            .children
            .iter()
            .filter_map(|node| {
                if let terminal_png_rust::xml::Node::Element(element) = node {
                    Some(element)
                } else {
                    None
                }
            })
            .collect();
        let original = elements
            .iter()
            .find(|element| {
                element
                    .attributes
                    .iter()
                    .any(|(key, value)| key == "p:title" && value == "original")
            })
            .expect("original node was lost");
        let extended = elements
            .iter()
            .find(|element| {
                element
                    .attributes
                    .iter()
                    .any(|(key, value)| key == "p:title" && value == "extended")
            })
            .unwrap();
        let original_id = original.attribute("r:nodeID").unwrap();
        let extended_id = extended.attribute("q:nodeID").unwrap();
        assert_ne!(original_id, extended_id);
        assert_ne!(extended_id, "xmp_0");
        assert_eq!(extended.attribute("p:nodeID").unwrap(), "shared");
        for element in &elements {
            for node in &element.children {
                if let terminal_png_rust::xml::Node::Element(child) = node {
                    match child.name.as_str() {
                        "p:original" => {
                            assert_eq!(child.attribute("r:nodeID").unwrap(), original_id)
                        }
                        "p:extended" => {
                            assert_eq!(child.attribute("q:nodeID").unwrap(), extended_id)
                        }
                        "p:custom" => assert_eq!(child.attribute("q:nodeID").unwrap(), "shared"),
                        _ => {}
                    }
                }
            }
        }
    }
}

#[test]
fn rdf_ids_match_only_the_same_resolved_fragment_resource() {
    for (identifier, about, replace) in [("photo", "#photo", true), ("photo", "#other", false)] {
        let standard = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}" xmlns:p="urn:custom" xml:base="https://photos.example/image"><r:Description r:ID="{identifier}" n:HasExtendedXMP="GUID" p:title="original"/></r:RDF>"#
        );
        let extended = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:p="urn:custom" xml:base="https://photos.example/image"><r:Description r:about="{about}" p:title="updated"/></r:RDF>"#
        );
        let metadata = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20).unwrap();
        let xml = xmp(&metadata);
        assert_eq!(xml.contains("original"), !replace, "{xml}");
        assert!(xml.contains("updated"));
    }
}

#[test]
fn merged_packets_do_not_duplicate_rdf_ids() {
    for extended_base in [
        "https://photos.example/original",
        "https://photos.example/other",
    ] {
        let standard = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:n="{NOTE}" xmlns:p="urn:custom" xml:base="https://photos.example/original"><r:Description r:ID="photo" n:HasExtendedXMP="GUID" p:title="original"/></r:RDF>"#
        );
        let extended = format!(
            r#"<r:RDF xmlns:r="{RDF}" xmlns:p="urn:custom" xml:base="{extended_base}"><r:Description r:ID="photo" p:title="updated"/></r:RDF>"#
        );
        let metadata = photo_metadata::read(&jpeg(&standard, Some(&extended)), 1 << 20).unwrap();
        let xml = xmp(&metadata);
        assert!(
            xml.matches("r:ID=\"photo\"").count() <= 1,
            "Duplicate RDF IDs: {xml}"
        );
        assert_eq!(
            xml.contains("p:title=\"original\""),
            extended_base.ends_with("/other")
        );
        assert!(xml.contains("p:title=\"updated\""));
    }
}
