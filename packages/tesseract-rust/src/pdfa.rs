//! Archival finalization for retained scanned pages and embedded OCR fonts.
use lopdf::{Document, Object, Stream, dictionary};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) fn finalize(doc: &mut Document, part: u8) -> Result<(), String> {
    // An unembedded source font cannot be repaired by adding identification.
    doc.prune_objects();
    for object in doc.objects.values() {
        check(doc, object, part, 0)?;
        if let Object::Stream(stream) = object
            && stream.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Form")
        {
            check_content(&stream.get_plain_content().map_err(|e| e.to_string())?)?;
        }
    }
    for page in doc.get_pages().values() {
        check_content(&doc.get_page_content(*page).map_err(|e| e.to_string())?)?;
    }
    let mut fields = String::new();
    if let Ok(info) = doc
        .trailer
        .get(b"Info")
        .and_then(|v| doc.dereference(v))
        .and_then(|(_, v)| v.as_dict())
    {
        for (key, prefix, suffix) in [
            (
                b"Title".as_slice(),
                "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">",
                "</rdf:li></rdf:Alt></dc:title>",
            ),
            (
                b"Author",
                "<dc:creator><rdf:Seq><rdf:li>",
                "</rdf:li></rdf:Seq></dc:creator>",
            ),
            (
                b"Subject",
                "<dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">",
                "</rdf:li></rdf:Alt></dc:description>",
            ),
            (b"Keywords", "<pdf:Keywords>", "</pdf:Keywords>"),
            (b"Creator", "<xmp:CreatorTool>", "</xmp:CreatorTool>"),
            (b"Producer", "<pdf:Producer>", "</pdf:Producer>"),
        ] {
            if let Ok(value) = info.get(key) {
                let value =
                    lopdf::decode_text_string(value).map_err(|e| format!("PDF/A metadata: {e}"))?;
                fields.push_str(prefix);
                for c in value.chars() {
                    match c {
                        '&' => fields.push_str("&amp;"),
                        '<' => fields.push_str("&lt;"),
                        '>' => fields.push_str("&gt;"),
                        '\t' | '\n' | '\r' => fields.push(c),
                        c if c >= ' ' && c != '\u{fffe}' && c != '\u{ffff}' => fields.push(c),
                        _ => return Err("PDF/A metadata contains an invalid XML character".into()),
                    }
                }
                fields.push_str(suffix);
            }
        }
    }
    // XMP owns descriptive metadata, without a conflicting legacy Info copy.
    doc.trailer.remove(b"Info");
    let xmp = format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
        <x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\
        <rdf:Description rdf:about=\"\" xmlns:pdfaid=\"http://www.aiim.org/pdfa/ns/id/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:pdf=\"http://ns.adobe.com/pdf/1.3/\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\">\
        <pdfaid:part>{part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>{fields}\
        </rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end=\"w\"?>"
    );
    let metadata = doc.add_object(Stream::new(
        dictionary! {"Type" => "Metadata", "Subtype" => "XML"},
        xmp.into_bytes(),
    ));
    let profile = doc.add_object(Stream::new(
        dictionary! {"N" => 3},
        include_bytes!("../assets/sRGB-v2-micro.icc").to_vec(),
    ));
    let intent = doc.add_object(dictionary! {
        "Type" => "OutputIntent", "S" => "GTS_PDFA1",
        "OutputConditionIdentifier" => Object::string_literal("sRGB"),
        "Info" => Object::string_literal("sRGB IEC61966-2.1"), "DestOutputProfile" => profile
    });
    let catalog = doc.catalog_mut().map_err(|e| e.to_string())?;
    catalog.set("Metadata", metadata);
    catalog.set("OutputIntents", vec![Object::Reference(intent)]);
    doc.version = if part == 1 { "1.4" } else { "1.7" }.into();
    doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
    let id = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos()
        .to_be_bytes();
    doc.trailer.set(
        "ID",
        vec![
            Object::string_literal(id.to_vec()),
            Object::string_literal(id.to_vec()),
        ],
    );
    doc.prune_objects();
    Ok(())
}

fn check(doc: &Document, object: &Object, part: u8, depth: usize) -> Result<(), String> {
    if depth > 64 {
        return Err("PDF/A object depth limit exceeded".into());
    }
    let dict = match object {
        Object::Dictionary(dict) => dict,
        Object::Stream(stream) => &stream.dict,
        Object::Array(values) => {
            for value in values {
                check(doc, value, part, depth + 1)?;
            }
            return Ok(());
        }
        Object::Name(name)
            if name == b"DeviceCMYK"
                || name == b"LZWDecode"
                || part == 1 && name == b"JPXDecode" =>
        {
            return Err("PDF/A retained color space or compression requires --force-ocr".into());
        }
        _ => return Ok(()), // Indirect objects are checked once by the outer walk.
    };
    let name = |key: &[u8]| dict.get(key).and_then(Object::as_name).unwrap_or_default();
    if name(b"Type") == b"Font" && !matches!(name(b"Subtype"), b"Type0" | b"Type3") {
        let embedded = dict
            .get(b"FontDescriptor")
            .and_then(|v| doc.dereference(v))
            .and_then(|(_, v)| v.as_dict())
            .is_ok_and(|descriptor| {
                [b"FontFile".as_slice(), b"FontFile2", b"FontFile3"]
                    .iter()
                    .any(|key| {
                        descriptor
                            .get(key)
                            .and_then(|v| doc.dereference(v))
                            .and_then(|(_, v)| v.as_stream())
                            .is_ok_and(|stream| !stream.content.is_empty())
                    })
            });
        if !embedded {
            return Err("PDF/A requires embedded source fonts; use --force-ocr".into());
        }
    }
    for key in [
        b"AA".as_slice(),
        b"OpenAction",
        b"JavaScript",
        b"EmbeddedFiles",
        b"EF",
        b"OCProperties",
        b"AcroForm",
        b"Alternates",
        b"OPI",
        b"PS",
        b"XFA",
    ] {
        if dict.has(key) {
            return Err(format!(
                "PDF/A cannot retain {}; use ordinary PDF or --force-ocr",
                String::from_utf8_lossy(key)
            ));
        }
    }
    if name(b"Type") == b"Annot" || name(b"Type") == b"Action" {
        return Err("PDF/A cannot retain interactive annotations; use --force-ocr".into());
    }
    if part == 1
        && (dict
            .get(b"SMask")
            .is_ok_and(|v| v.as_name().ok() != Some(b"None"))
            || name(b"S") == b"Transparency"
            || [b"ca".as_slice(), b"CA"]
                .iter()
                .any(|key| dict.get(key).is_ok_and(|v| v.as_float().ok() != Some(1.)))
            || dict
                .get(b"BM")
                .is_ok_and(|v| !matches!(v.as_name().ok(), Some(b"Normal" | b"Compatible"))))
    {
        return Err("PDF/A-1 transparency requires --force-ocr".into());
    }
    for (_, value) in dict.iter() {
        check(doc, value, part, depth + 1)?;
    }
    Ok(())
}

fn check_content(bytes: &[u8]) -> Result<(), String> {
    let content =
        lopdf::content::Content::decode(bytes).map_err(|e| format!("PDF/A content: {e}"))?;
    if content.operations.iter().any(|operation| {
        matches!(operation.operator.as_str(), "k" | "K")
            || matches!(operation.operator.as_str(), "cs" | "CS")
                && operation.operands.first().and_then(|v| v.as_name().ok()) == Some(b"DeviceCMYK")
    }) {
        return Err("PDF/A CMYK page content requires --force-ocr".into());
    }
    Ok(())
}
