#![cfg(feature = "pdf")]
use lopdf::{Document, Object};
use poe_tesseract::{
    Options,
    pdf::{PdfOptions, recognize_pdf},
};

// OCRmyPDF 16.10.4: pdfa aliases PDF/A-2b, the default archival format.
// https://github.com/ocrmypdf/OCRmyPDF/blob/v16.10.4/src/ocrmypdf/cli.py
#[test]
fn archival_modes_embed_identification_color_and_fonts_without_losing_text() {
    let input = include_bytes!("fixtures/scanned.pdf");
    let ordinary = recognize_pdf(
        input,
        &Options::default(),
        &PdfOptions {
            output_type: "pdf".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(
        !Document::load_mem(&ordinary.pdf)
            .unwrap()
            .catalog()
            .unwrap()
            .has(b"Metadata")
    );
    for (mode, part) in [
        ("auto", 2),
        ("pdfa", 2),
        ("pdfa-1", 1),
        ("pdfa-2", 2),
        ("pdfa-3", 3),
    ] {
        let result = recognize_pdf(
            &ordinary.pdf,
            &Options::default(),
            &PdfOptions {
                output_type: mode.into(),
                skip_text: true,
                ..Default::default()
            },
        )
        .unwrap_or_else(|error| panic!("{mode}: {error}"));
        let doc = Document::load_mem(&result.pdf).unwrap();
        assert_eq!(doc.version, if part == 1 { "1.4" } else { "1.7" });
        assert_eq!(result.text, "[OCR skipped on page(s) 1]");
        assert!(doc.extract_text(&[1]).unwrap().contains("HELLO WORLD"));
        let catalog = doc.catalog().unwrap();
        let metadata = doc
            .dereference(catalog.get(b"Metadata").unwrap())
            .unwrap()
            .1
            .as_stream()
            .unwrap();
        assert!(!metadata.dict.has(b"Filter"));
        let xmp = String::from_utf8(metadata.content.clone()).unwrap();
        assert!(xmp.contains(&format!("<pdfaid:part>{part}</pdfaid:part>")));
        assert!(xmp.contains("<pdfaid:conformance>B</pdfaid:conformance>"));
        let intent = &catalog.get(b"OutputIntents").unwrap().as_array().unwrap()[0];
        let intent = doc.dereference(intent).unwrap().1.as_dict().unwrap();
        assert_eq!(intent.get(b"S").unwrap().as_name().unwrap(), b"GTS_PDFA1");
        let profile = doc
            .dereference(intent.get(b"DestOutputProfile").unwrap())
            .unwrap()
            .1
            .as_stream()
            .unwrap();
        assert_eq!(&profile.get_plain_content().unwrap()[36..40], b"acsp");
        assert_eq!(doc.trailer.get(b"ID").unwrap().as_array().unwrap().len(), 2);
        assert!(
            doc.objects
                .values()
                .any(|object| object.as_dict().is_ok_and(|dict| dict.has(b"FontFile2")))
        );
        // The source image is retained, not replaced by a rasterized document.
        let original = Document::load_mem(&ordinary.pdf).unwrap();
        for (id, object) in &original.objects {
            if object.as_stream().is_ok_and(|s| {
                s.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image")
            }) {
                assert_eq!(doc.get_object(*id).unwrap(), object);
            }
        }
    }
}

#[test]
fn default_output_is_archival_and_respects_serialized_output_limit() {
    let input = include_bytes!("fixtures/scanned.pdf");
    let result = recognize_pdf(input, &Options::default(), &PdfOptions::default()).unwrap();
    assert!(String::from_utf8_lossy(&result.pdf).contains("<pdfaid:part>2</pdfaid:part>"));
    let error = recognize_pdf(
        &result.pdf,
        &Options {
            limits: poe_tesseract::Limits {
                max_output_bytes: 1024,
                ..Default::default()
            },
            ..Default::default()
        },
        &PdfOptions {
            skip_text: true,
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("output byte limit"), "{error}");
}

#[test]
fn unembedded_fonts_are_not_mislabeled_as_archival() {
    let result = recognize_pdf(
        include_bytes!("fixtures/scanned.pdf"),
        &Options::default(),
        &PdfOptions {
            output_type: "pdf".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let mut doc = Document::load_mem(&result.pdf).unwrap();
    for object in doc.objects.values_mut() {
        if let Ok(dict) = object.as_dict_mut() {
            dict.remove(b"FontFile2");
        }
    }
    let mut input = Vec::new();
    doc.save_to(&mut input).unwrap();
    let error = recognize_pdf(
        &input,
        &Options::default(),
        &PdfOptions {
            skip_text: true,
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(
        error.starts_with("PDF/A requires embedded source fonts"),
        "{error}"
    );
    assert!(
        recognize_pdf(
            &input,
            &Options::default(),
            &PdfOptions {
                skip_text: true,
                output_type: "pdf".into(),
                ..Default::default()
            }
        )
        .is_ok()
    );
}

#[test]
fn archival_metadata_preserves_unicode_and_escapes_xml() {
    let result = recognize_pdf(
        include_bytes!("fixtures/scanned.pdf"),
        &Options::default(),
        &PdfOptions {
            title: Some("Résumé 世界 <scan> & archive".into()),
            author: Some("Writer".into()),
            subject: Some(String::new()),
            keywords: Some("scan,doc".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let doc = Document::load_mem(&result.pdf).unwrap();
    let metadata = doc
        .dereference(doc.catalog().unwrap().get(b"Metadata").unwrap())
        .unwrap()
        .1
        .as_stream()
        .unwrap();
    let xmp = String::from_utf8(metadata.content.clone()).unwrap();
    assert!(xmp.contains("Résumé 世界 &lt;scan&gt; &amp; archive"));
    assert!(xmp.contains("<rdf:li>Writer</rdf:li>"));
    assert!(xmp.contains("<pdf:Keywords>scan,doc</pdf:Keywords>"));
    assert!(!doc.trailer.has(b"Info"));
    assert!(result.text.contains("HELLO WORLD"));
}
