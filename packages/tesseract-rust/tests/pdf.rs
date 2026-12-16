#![cfg(feature = "pdf")]
use lopdf::{Document, Object, Stream, dictionary};
use poe_tesseract::{
    Options,
    pdf::{PdfOptions, recognize_pdf},
};

fn scanned_pdf() -> Vec<u8> {
    let image = image::load_from_memory(include_bytes!("fixtures/english.png"))
        .unwrap()
        .into_rgb8();
    let mut doc = Document::with_version("1.7");
    let pages = doc.new_object_id();
    let image_id = doc.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => image.width(), "Height" => image.height(), "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 }, image.into_raw()));
    let content = doc.add_object(Stream::new(
        dictionary! {},
        b"q 600 0 0 110 0 0 cm /Scan Do Q".to_vec(),
    ));
    let page = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages, "MediaBox" => vec![0.into(),0.into(),600.into(),110.into()], "Resources" => dictionary! { "XObject" => dictionary! { "Scan" => image_id } }, "Contents" => content });
    doc.objects.insert(
        pages,
        dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }
            .into(),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    doc.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn scanned_pdf_becomes_searchable_and_retains_original_image() {
    let original = scanned_pdf();
    let result = recognize_pdf(&original, &Options::default(), &PdfOptions::default()).unwrap();
    assert!(result.text.contains("HELLO WORLD"), "{}", result.text);
    let doc = Document::load_mem(&result.pdf).unwrap();
    assert_eq!(doc.get_pages().len(), 1);
    let extracted = doc.extract_text(&[1]).unwrap();
    assert!(extracted.contains("HELLO WORLD"), "{extracted:?}");
    assert!(doc.objects.values().any(|o| o.as_stream().is_ok_and(|s| {
        s.dict
            .get(b"Subtype")
            .is_ok_and(|v| v.as_name().is_ok_and(|name| name == b"Image"))
    })));
}

#[test]
fn overlay_starts_with_the_original_page_graphics_state() {
    let mut doc = Document::load_mem(&scanned_pdf()).unwrap();
    let page = *doc.get_pages().get(&1).unwrap();
    let content_id = doc.get_page_contents(page)[0];
    // A page is allowed to leave its transformation and clipping state in effect.
    doc.get_object_mut(content_id)
        .unwrap()
        .as_stream_mut()
        .unwrap()
        .set_plain_content(b"600 0 0 110 0 0 cm /Scan Do".to_vec());
    let mut input = Vec::new();
    doc.save_to(&mut input).unwrap();
    let result = recognize_pdf(&input, &Options::default(), &PdfOptions::default()).unwrap();
    let doc = Document::load_mem(&result.pdf).unwrap();
    let content = lopdf::content::Content::decode(&doc.get_page_content(page).unwrap()).unwrap();
    let mut saved = Vec::new();
    let mut transformed = false;
    for operation in content.operations {
        match operation.operator.as_str() {
            "q" => saved.push(transformed),
            "Q" => transformed = saved.pop().unwrap(),
            "cm" => transformed = true,
            "Tj" => assert!(!transformed, "OCR text inherited the image transformation"),
            _ => {}
        }
    }
}

#[test]
fn pdf_rejects_invalid_limits_before_parsing() {
    let options = Options {
        limits: poe_tesseract::Limits {
            timeout_ms: 0,
            ..Default::default()
        },
        ..Options::default()
    };
    let error = recognize_pdf(b"not a PDF", &options, &PdfOptions::default()).unwrap_err();
    assert!(error.contains("limits"), "{error}");
}

#[test]
fn cancelled_pdf_does_not_parse_input() {
    let cancelled = std::sync::atomic::AtomicBool::new(true);
    let options = Options {
        cancellation: Some(&cancelled),
        ..Options::default()
    };
    let error = recognize_pdf(b"not a PDF", &options, &PdfOptions::default()).unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}

#[test]
fn existing_text_requires_an_explicit_policy() {
    let first = recognize_pdf(&scanned_pdf(), &Options::default(), &PdfOptions::default()).unwrap();
    assert!(
        recognize_pdf(&first.pdf, &Options::default(), &PdfOptions::default())
            .unwrap_err()
            .contains("text")
    );
    let skipped = recognize_pdf(
        &first.pdf,
        &Options::default(),
        &PdfOptions {
            skip_text: true,
            ..PdfOptions::default()
        },
    )
    .unwrap();
    assert!(
        Document::load_mem(&skipped.pdf)
            .unwrap()
            .extract_text(&[1])
            .unwrap()
            .contains("HELLO")
    );
}

#[test]
fn malformed_documents_and_page_limits_are_rejected() {
    assert!(recognize_pdf(b"not a pdf", &Options::default(), &PdfOptions::default()).is_err());
    assert!(
        recognize_pdf(
            &scanned_pdf(),
            &Options::default(),
            &PdfOptions {
                max_pages: 0,
                ..PdfOptions::default()
            }
        )
        .is_err()
    );
}

#[test]
fn skipped_sidecars_match_ocrmypdf_and_force_ocr_replaces_existing_text() {
    let first = recognize_pdf(&scanned_pdf(), &Options::default(), &PdfOptions::default()).unwrap();
    let skipped = recognize_pdf(
        &first.pdf,
        &Options::default(),
        &PdfOptions {
            skip_text: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(skipped.text, "[OCR skipped on page(s) 1]");
    assert!(!first.text.ends_with('\x0c'));
    let forced = recognize_pdf(
        &first.pdf,
        &Options::default(),
        &PdfOptions {
            force_ocr: true,
            output_type: "pdf".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(forced.text.contains("HELLO WORLD"));
    let doc = Document::load_mem(&forced.pdf).unwrap();
    assert_eq!(doc.extract_text(&[1]).unwrap().matches("HELLO").count(), 1);
}

#[test]
fn deskew_and_optimization_write_readable_pdf_pages() {
    let result = recognize_pdf(
        &scanned_pdf(),
        &Options::default(),
        &PdfOptions {
            deskew: true,
            optimize: 3,
            output_type: "pdf".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(result.text.contains("HELLO WORLD"));
    assert!(
        Document::load_mem(&result.pdf)
            .unwrap()
            .extract_text(&[1])
            .unwrap()
            .contains("HELLO WORLD")
    );
}

#[test]
fn skip_sidecar_compresses_consecutive_page_ranges() {
    let first = recognize_pdf(&scanned_pdf(), &Options::default(), &PdfOptions::default()).unwrap();
    let mut doc = Document::load_mem(&first.pdf).unwrap();
    let page_id = *doc.get_pages().values().next().unwrap();
    let page = doc.get_dictionary(page_id).unwrap().clone();
    let parent = page.get(b"Parent").unwrap().as_reference().unwrap();
    let second = doc.add_object(page);
    let pages = doc.get_dictionary_mut(parent).unwrap();
    pages.set(
        "Kids",
        vec![Object::Reference(page_id), Object::Reference(second)],
    );
    pages.set("Count", 2);
    let mut input = Vec::new();
    doc.save_to(&mut input).unwrap();
    let result = recognize_pdf(
        &input,
        &Options::default(),
        &PdfOptions {
            skip_text: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(result.text, "[OCR skipped on page(s) 1-2]");
}

#[test]
fn oversampling_never_reduces_the_original_image_resolution() {
    for (oversample, expected_width) in [(0, 1200), (36, 1200), (144, 2400)] {
        let result = recognize_pdf(
            include_bytes!("fixtures/scanned.pdf"),
            &Options::default(),
            &PdfOptions {
                force_ocr: true,
                oversample,
                ..Default::default()
            },
        )
        .unwrap();
        let doc = Document::load_mem(&result.pdf).unwrap();
        let images: Vec<_> = doc
            .objects
            .values()
            .filter_map(|o| o.as_stream().ok())
            .filter(|s| s.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image"))
            .collect();
        assert_eq!(images.len(), 1);
        assert_eq!(
            images[0].dict.get(b"Width").unwrap().as_i64().unwrap(),
            expected_width
        );
        assert!(result.text.contains("HELLO WORLD"));
    }
}

#[test]
fn lossless_optimization_preserves_embedded_image_pixels() {
    let input = scanned_pdf();
    let plain = recognize_pdf(
        &input,
        &Options::default(),
        &PdfOptions {
            optimize: 0,
            ..Default::default()
        },
    )
    .unwrap();
    let optimized = recognize_pdf(
        &input,
        &Options::default(),
        &PdfOptions {
            optimize: 1,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(optimized.pdf.len() < plain.pdf.len());
    let pixels = |bytes: &[u8]| {
        Document::load_mem(bytes)
            .unwrap()
            .objects
            .values()
            .filter_map(|o| o.as_stream().ok())
            .find(|s| s.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image"))
            .unwrap()
            .get_plain_content()
            .unwrap()
    };
    assert_eq!(pixels(&plain.pdf), pixels(&optimized.pdf));
}

#[test]
fn png_and_jpeg_inputs_become_searchable_at_the_requested_page_size() {
    let png = include_bytes!("fixtures/english.png");
    let image = image::load_from_memory(png).unwrap().into_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95)
        .encode_image(&image)
        .unwrap();
    for input in [png.as_slice(), jpeg.as_slice()] {
        let result = recognize_pdf(
            input,
            &Options::default(),
            &PdfOptions {
                image_dpi: Some(300),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(result.pages, 1);
        assert!(result.text.contains("HELLO WORLD"), "{}", result.text);
        let doc = Document::load_mem(&result.pdf).unwrap();
        assert!(doc.extract_text(&[1]).unwrap().contains("HELLO WORLD"));
        let page = *doc.get_pages().get(&1).unwrap();
        let rect = doc
            .get_dictionary(page)
            .unwrap()
            .get(b"MediaBox")
            .unwrap()
            .as_array()
            .unwrap();
        assert!((rect[2].as_float().unwrap() - image.width() as f32 * 72. / 300.).abs() < 0.001);
        assert!((rect[3].as_float().unwrap() - image.height() as f32 * 72. / 300.).abs() < 0.001);
    }
}

#[test]
fn image_input_requires_resolution_and_obeys_pixel_and_output_limits() {
    let input = include_bytes!("fixtures/english.png");
    let error = recognize_pdf(input, &Options::default(), &PdfOptions::default()).unwrap_err();
    assert!(error.contains("--image-dpi"), "{error}");
    for limits in [
        poe_tesseract::Limits {
            max_pixels: 1,
            ..Default::default()
        },
        poe_tesseract::Limits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        let error = recognize_pdf(
            input,
            &Options {
                limits,
                ..Default::default()
            },
            &PdfOptions {
                image_dpi: Some(300),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(error.contains("limit"), "{error}");
    }
}

#[test]
fn image_density_metadata_sets_page_size_and_explicit_dpi_overrides_it() {
    let image = image::load_from_memory(include_bytes!("fixtures/english.png"))
        .unwrap()
        .into_rgb8();
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, image.width(), image.height());
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_pixel_dims(Some(png::PixelDimensions {
            xppu: 11811,
            yppu: 11811,
            unit: png::Unit::Meter,
        }));
        encoder
            .write_header()
            .unwrap()
            .write_image_data(image.as_raw())
            .unwrap();
    }
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95);
    encoder.set_pixel_density(image::codecs::jpeg::PixelDensity::dpi(300));
    encoder.encode_image(&image).unwrap();
    for input in [png.as_slice(), jpeg.as_slice()] {
        for image_dpi in [None, Some(150)] {
            let result = recognize_pdf(
                input,
                &Options::default(),
                &PdfOptions {
                    image_dpi,
                    ..Default::default()
                },
            )
            .unwrap();
            assert!(result.text.contains("HELLO WORLD"));
            let doc = Document::load_mem(&result.pdf).unwrap();
            let page = *doc.get_pages().get(&1).unwrap();
            let rect = doc
                .get_dictionary(page)
                .unwrap()
                .get(b"MediaBox")
                .unwrap()
                .as_array()
                .unwrap();
            let dpi = image_dpi.unwrap_or(300) as f32;
            assert!((rect[2].as_float().unwrap() - image.width() as f32 * 72. / dpi).abs() < 0.01);
        }
    }
}

#[test]
fn metadata_overrides_are_unicode_and_preserve_unspecified_info() {
    let mut input = Document::load_mem(&scanned_pdf()).unwrap();
    let info = input.add_object(dictionary! {
        "Title" => Object::string_literal("Old"),
        "Author" => Object::string_literal("Original author"),
        "Subject" => Object::string_literal("Old subject"),
        "Custom" => Object::string_literal("Retained")
    });
    input.trailer.set("Info", info);
    let xmp = input.add_object(Stream::new(
        dictionary! { "Type" => "Metadata", "Subtype" => "XML" },
        b"<old-metadata/>".to_vec(),
    ));
    input.catalog_mut().unwrap().set("Metadata", xmp);
    let mut bytes = Vec::new();
    input.save_to(&mut bytes).unwrap();
    let result = recognize_pdf(
        &bytes,
        &Options::default(),
        &PdfOptions {
            output_type: "pdf".into(),
            title: Some("Résumé 世界".into()),
            subject: Some(String::new()),
            keywords: Some("scan, document".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let doc = Document::load_mem(&result.pdf).unwrap();
    let info = doc
        .get_dictionary(doc.trailer.get(b"Info").unwrap().as_reference().unwrap())
        .unwrap();
    for (key, expected) in [
        ("Title", "Résumé 世界"),
        ("Subject", ""),
        ("Keywords", "scan, document"),
    ] {
        let bytes = info.get(key.as_bytes()).unwrap().as_str().unwrap();
        assert_eq!(&bytes[..2], &[0xfe, 0xff]);
        let utf16: Vec<_> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_be_bytes(*b))
            .collect();
        assert_eq!(String::from_utf16(&utf16).unwrap(), expected);
    }
    assert_eq!(
        info.get(b"Author").unwrap().as_str().unwrap(),
        b"Original author"
    );
    assert_eq!(info.get(b"Custom").unwrap().as_str().unwrap(), b"Retained");
    assert!(!doc.catalog().unwrap().has(b"Metadata"));
    assert!(doc.extract_text(&[1]).unwrap().contains("HELLO WORLD"));
    let unchanged = recognize_pdf(&bytes, &Options::default(), &PdfOptions::default()).unwrap();
    assert!(
        Document::load_mem(&unchanged.pdf)
            .unwrap()
            .catalog()
            .unwrap()
            .has(b"Metadata")
    );
    let error = recognize_pdf(
        &bytes,
        &Options {
            limits: poe_tesseract::Limits {
                max_output_bytes: 20_000,
                ..Default::default()
            },
            ..Default::default()
        },
        &PdfOptions {
            title: Some("x".repeat(20_000)),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("metadata output byte limit"), "{error}");
}
