#![cfg(feature = "pdf")]
use lopdf::{Document, Object, Stream, dictionary};
use poe_tesseract::{
    Options,
    pdf::{PdfOptions, recognize_pdf},
};

fn save(mut doc: Document) -> Vec<u8> {
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    bytes
}

fn options() -> PdfOptions {
    PdfOptions {
        output_type: "pdf".into(),
        optimize: 0,
        ..Default::default()
    }
}

#[test]
fn redo_removes_old_invisible_text_and_keeps_visible_text_and_scan() {
    let mut doc = Document::load_mem(include_bytes!("fixtures/scanned.pdf")).unwrap();
    let page = doc.get_pages()[&1];
    let font =
        doc.add_object(dictionary! {"Type"=>"Font", "Subtype"=>"Type1", "BaseFont"=>"Helvetica"});
    let original = doc.get_page_content(page).unwrap();
    let mut resources = doc
        .get_dictionary(page)
        .unwrap()
        .get(b"Resources")
        .unwrap()
        .as_dict()
        .unwrap()
        .clone();
    resources.set("Font", dictionary! {"Digital"=>font});
    doc.get_dictionary_mut(page)
        .unwrap()
        .set("Resources", resources);
    doc.add_page_contents(page, b"BT /Digital 12 Tf 3 Tr 1 0 0 1 10 10 Tm (STALE OCR) Tj ET\nBT /Digital 12 Tf 0 Tr 1 0 0 1 10 10 Tm (DIGITAL) Tj ET\n".to_vec()).unwrap();
    let input = save(doc);
    let result = recognize_pdf(
        &input,
        &Options::default(),
        &PdfOptions {
            redo_ocr: true,
            ..options()
        },
    )
    .unwrap();
    assert!(result.text.contains("HELLO WORLD"), "{}", result.text);
    assert!(!result.text.contains("DIGITAL"));
    let doc = Document::load_mem(&result.pdf).unwrap();
    let text = doc.extract_text(&[1]).unwrap();
    assert!(!text.contains("STALE"), "{text}");
    assert_eq!(text.matches("DIGITAL").count(), 1, "{text}");
    assert_eq!(text.matches("HELLO WORLD").count(), 1, "{text}");
    let content = String::from_utf8(doc.get_page_content(page).unwrap()).unwrap();
    assert!(content.contains("(DIGITAL) Tj"));
    assert!(content.contains(std::str::from_utf8(&original).unwrap().trim()));
}

#[test]
fn selected_pages_keep_neighbors_and_skip_their_text_policy() {
    let mut doc = Document::load_mem(include_bytes!("fixtures/scanned.pdf")).unwrap();
    let first = doc.get_pages()[&1];
    let template = doc.get_dictionary(first).unwrap().clone();
    let parent = template.get(b"Parent").unwrap().as_reference().unwrap();
    let second = doc.add_object(template.clone());
    let third = doc.add_object(template);
    let tree = doc.get_dictionary_mut(parent).unwrap();
    tree.set(
        "Kids",
        vec![
            Object::Reference(first),
            Object::Reference(second),
            Object::Reference(third),
        ],
    );
    tree.set("Count", 3);
    let original = doc.get_page_content(first).unwrap();
    let result = recognize_pdf(
        &save(doc),
        &Options::default(),
        &PdfOptions {
            pages: Some("2".into()),
            ..options()
        },
    )
    .unwrap();
    assert_eq!(result.pages, 3);
    assert!(
        result
            .text
            .starts_with("[OCR skipped on page(s) 1]\x0cHELLO WORLD"),
        "{}",
        result.text
    );
    assert!(result.text.ends_with("\x0c[OCR skipped on page(s) 3]"));
    let doc = Document::load_mem(&result.pdf).unwrap();
    assert_eq!(doc.get_page_content(first).unwrap(), original);
    assert_eq!(doc.get_page_content(third).unwrap(), original);
    assert!(doc.extract_text(&[1, 3]).unwrap().trim().is_empty());
    assert!(doc.extract_text(&[2]).unwrap().contains("HELLO WORLD"));
}

#[test]
fn cleaning_only_changes_the_final_image_when_requested() {
    let input = include_bytes!("fixtures/scanned.pdf");
    let original = Document::load_mem(input).unwrap();
    let page = original.get_pages()[&1];
    let content = original.get_page_content(page).unwrap();
    for (clean, clean_final, remove_background) in [
        (true, false, false),
        (false, true, false),
        (false, false, true),
    ] {
        let result = recognize_pdf(
            input,
            &Options::default(),
            &PdfOptions {
                clean,
                clean_final,
                remove_background,
                ..options()
            },
        )
        .unwrap();
        assert!(result.text.contains("HELLO WORLD"));
        let doc = Document::load_mem(&result.pdf).unwrap();
        let output = doc.get_page_content(page).unwrap();
        if clean {
            assert!(output.windows(content.len()).any(|bytes| bytes == content));
        } else {
            assert!(String::from_utf8(output).unwrap().contains("/OCRPage Do"));
        }
    }
}

#[test]
fn rotation_retains_scan_bytes_and_aligns_the_text_layer() {
    let image = image::load_from_memory(include_bytes!("fixtures/orientation.png"))
        .unwrap()
        .to_rgb8();
    let mut doc = Document::with_version("1.7");
    let pages = doc.new_object_id();
    let pixels = image.into_raw();
    let image_id = doc.add_object(Stream::new(dictionary! {"Type"=>"XObject", "Subtype"=>"Image", "Width"=>1000, "Height"=>650, "ColorSpace"=>"DeviceRGB", "BitsPerComponent"=>8}, pixels.clone()));
    let content = doc.add_object(Stream::new(
        dictionary! {},
        b"q 500 0 0 325 0 0 cm /Scan Do Q".to_vec(),
    ));
    let page = doc.add_object(dictionary! {"Type"=>"Page", "Parent"=>pages, "MediaBox"=>vec![0.into(),0.into(),500.into(),325.into()], "Rotate"=>90, "Resources"=>dictionary! {"XObject"=>dictionary! {"Scan"=>image_id}}, "Contents"=>content});
    doc.objects.insert(
        pages,
        dictionary! {"Type"=>"Pages", "Kids"=>vec![Object::Reference(page)], "Count"=>1}.into(),
    );
    let catalog = doc.add_object(dictionary! {"Type"=>"Catalog", "Pages"=>pages});
    doc.trailer.set("Root", catalog);
    let result = recognize_pdf(
        &save(doc),
        &Options::default(),
        &PdfOptions {
            rotate_pages: true,
            rotate_pages_threshold: 0.,
            ..options()
        },
    )
    .unwrap();
    assert!(result.text.contains("Delivery note"), "{}", result.text);
    let doc = Document::load_mem(&result.pdf).unwrap();
    assert_eq!(
        doc.get_dictionary(page)
            .unwrap()
            .get(b"Rotate")
            .unwrap()
            .as_i64()
            .unwrap(),
        0
    );
    assert_eq!(
        doc.get_object(image_id)
            .unwrap()
            .as_stream()
            .unwrap()
            .get_plain_content()
            .unwrap(),
        pixels
    );
    let content = lopdf::content::Content::decode(&doc.get_page_content(page).unwrap()).unwrap();
    let baseline = content
        .operations
        .iter()
        .find(|op| op.operator == "Tm")
        .unwrap();
    let x = baseline.operands[4].as_float().unwrap();
    let y = baseline.operands[5].as_float().unwrap();
    assert!((20.0..40.0).contains(&x), "{x}");
    assert!((280.0..295.0).contains(&y), "{y}");
}

#[test]
fn mixed_packet_rotates_only_the_sideways_scan() {
    let input = include_bytes!("fixtures/mixed-packet.pdf");
    let original = Document::load_mem(input).unwrap();
    let result = recognize_pdf(
        input,
        &Options::default(),
        &PdfOptions {
            skip_text: true,
            rotate_pages: true,
            rotate_pages_threshold: 2.,
            ..options()
        },
    )
    .unwrap();
    assert!(result.text.contains("INVOICE INV-00731"), "{}", result.text);
    assert!(
        result.text.contains("DELIVERY NOTE DN-0042"),
        "{}",
        result.text
    );
    let doc = Document::load_mem(&result.pdf).unwrap();
    for (number, id) in doc.get_pages() {
        assert_eq!(
            doc.get_dictionary(id)
                .unwrap()
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            if number == 3 { 90 } else { 0 }
        );
        if number == 1 {
            assert_eq!(
                doc.get_page_content(id).unwrap(),
                original.get_page_content(id).unwrap()
            );
        }
        for content in original.get_page_contents(id) {
            assert_eq!(
                doc.get_object(content)
                    .unwrap()
                    .as_stream()
                    .unwrap()
                    .get_plain_content()
                    .unwrap(),
                original
                    .get_object(content)
                    .unwrap()
                    .as_stream()
                    .unwrap()
                    .get_plain_content()
                    .unwrap()
            );
        }
    }
    assert!(
        doc.extract_text(&[3])
            .unwrap()
            .contains("Boxes received: 17")
    );
}

#[test]
fn page_selection_does_not_reject_unselected_digital_text() {
    let mut doc = Document::load_mem(include_bytes!("fixtures/scanned.pdf")).unwrap();
    let first = doc.get_pages()[&1];
    let template = doc.get_dictionary(first).unwrap().clone();
    let parent = template.get(b"Parent").unwrap().as_reference().unwrap();
    let second = doc.add_object(template);
    let font =
        doc.add_object(dictionary! {"Type"=>"Font", "Subtype"=>"Type1", "BaseFont"=>"Helvetica"});
    doc.get_dictionary_mut(first)
        .unwrap()
        .get_mut(b"Resources")
        .unwrap()
        .as_dict_mut()
        .unwrap()
        .set("Font", dictionary! {"Digital"=>font});
    doc.add_page_contents(
        first,
        b"BT /Digital 12 Tf 10 10 Td (DIGITAL COVER) Tj ET".to_vec(),
    )
    .unwrap();
    let original = doc.get_page_content(first).unwrap();
    let tree = doc.get_dictionary_mut(parent).unwrap();
    tree.set(
        "Kids",
        vec![Object::Reference(first), Object::Reference(second)],
    );
    tree.set("Count", 2);
    let result = recognize_pdf(
        &save(doc),
        &Options::default(),
        &PdfOptions {
            pages: Some("2".into()),
            ..options()
        },
    )
    .unwrap();
    let doc = Document::load_mem(&result.pdf).unwrap();
    assert_eq!(doc.get_page_content(first).unwrap(), original);
    assert!(doc.extract_text(&[1]).unwrap().contains("DIGITAL COVER"));
    assert!(doc.extract_text(&[2]).unwrap().contains("HELLO WORLD"));
}

#[test]
fn orientation_and_cleanup_preserve_resource_limits() {
    let input = include_bytes!("fixtures/scanned.pdf");
    for pdf in [
        PdfOptions {
            rotate_pages: true,
            ..options()
        },
        PdfOptions {
            clean_final: true,
            remove_background: true,
            ..options()
        },
    ] {
        let bounded = Options {
            limits: poe_tesseract::Limits {
                max_pixels: 1,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(
            recognize_pdf(input, &bounded, &pdf)
                .unwrap_err()
                .contains("pixel limit")
        );
    }
    let bounded = Options {
        limits: poe_tesseract::Limits {
            max_model_bytes: poe_tesseract::ENGLISH.len(),
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(
        recognize_pdf(
            input,
            &bounded,
            &PdfOptions {
                rotate_pages: true,
                ..options()
            }
        )
        .unwrap_err()
        .contains("model byte limit")
    );
}
