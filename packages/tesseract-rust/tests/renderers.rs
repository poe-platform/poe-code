use poe_tesseract::{Options, recognize};

#[cfg(feature = "pdf")]
#[test]
fn combined_pdf_is_searchable_and_preserves_both_tiff_pages() {
    let config = vec!["tessedit_create_pdf 1\ntessedit_create_txt 1\ntessedit_create_alto 1\ntessedit_write_images 1".into()];
    let result = recognize(
        include_bytes!("fixtures/two-pages.tiff"),
        &Options {
            config: &config,
            ..Options::default()
        },
    )
    .unwrap();
    let artifact = |extension| {
        &result
            .artifacts
            .iter()
            .find(|item| item.extension == extension)
            .unwrap()
            .data
    };
    let doc = lopdf::Document::load_mem(artifact("pdf")).unwrap();
    assert_eq!(doc.get_pages().len(), 2);
    let text = doc.extract_text(&[1, 2]).unwrap();
    assert!(text.contains("HELLO"), "{text}");
    assert!(text.contains("SECOND"), "{text}");
    let xml = String::from_utf8_lossy(artifact("xml"));
    assert_eq!(xml.matches("<Page ").count(), 2);
    assert!(xml.ends_with("</Layout></alto>\n"));
    let mut tiff =
        tiff::decoder::Decoder::new(std::io::Cursor::new(artifact("processed.tif"))).unwrap();
    assert!(tiff.more_images());
    tiff.next_image().unwrap();
    assert!(!tiff.more_images());
}

#[test]
fn configs_override_renderer_flags_and_box_collisions_fail_before_ocr() {
    let config = vec![
        "tessedit_create_tsv 1\ntessedit_create_txt 1".into(),
        "tessedit_create_tsv 0".into(),
    ];
    let result = recognize(
        include_bytes!("fixtures/english.png"),
        &Options {
            config: &config,
            ..Options::default()
        },
    )
    .unwrap();
    assert_eq!(result.artifacts.len(), 1);
    assert_eq!(result.artifacts[0].extension, "txt");
    let config = vec!["tessedit_create_boxfile 1\ntessedit_create_lstmbox 1".into()];
    let error = recognize(
        b"invalid",
        &Options {
            config: &config,
            ..Options::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("box renderer"), "{error}");
}

#[test]
fn page_xml_accepts_memory_images_without_a_host_filename() {
    let config = vec!["tessedit_create_page_xml 1".into()];
    let result = recognize(
        include_bytes!("fixtures/english.png"),
        &Options {
            config: &config,
            ..Options::default()
        },
    )
    .unwrap();
    let xml = String::from_utf8_lossy(&result.artifacts[0].data);
    assert_eq!(result.artifacts[0].extension, "page.xml");
    assert!(xml.contains("<PcGts "), "{xml}");
    assert!(xml.contains("imageFilename=\"image\""), "{xml}");
    assert!(xml.contains("HELLO WORLD"), "{xml}");
    assert!(xml.ends_with("</Page>\n</PcGts>\n"), "{xml}");
}

#[test]
fn artifacts_and_legacy_result_fields_share_one_output_budget() {
    let image = include_bytes!("fixtures/english.png");
    let result = recognize(image, &Options::default()).unwrap();
    let total = result.text.len()
        + result.tsv.len()
        + result.hocr.len()
        + result.diagnostics.len()
        + result
            .artifacts
            .iter()
            .map(|item| item.data.len())
            .sum::<usize>();
    let options = Options {
        limits: poe_tesseract::Limits {
            max_output_bytes: total - 1,
            ..Default::default()
        },
        ..Options::default()
    };
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("output byte limit")
    );
}
