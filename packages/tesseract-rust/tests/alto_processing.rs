use poe_tesseract::{Limits, Options, recognize, version};

#[test]
fn alto_records_processing_software_once_per_document() {
    // Tesseract 5.5.2 src/api/altorenderer.cpp:96-108 records these elements.
    let namespace = "http://www.loc.gov/standards/alto/ns-v3#";
    for config in [
        "tessedit_create_alto 1",
        "tessedit_create_alto 1\ntessedit_create_txt 1\ntessedit_create_tsv 1",
    ] {
        let config = vec![config.into()];
        for (image, pages) in [
            (include_bytes!("fixtures/english.png").as_slice(), 1),
            (include_bytes!("fixtures/two-pages.tiff").as_slice(), 2),
        ] {
            let result = recognize(
                image,
                &Options {
                    config: &config,
                    dpi: Some(300),
                    ..Options::default()
                },
            )
            .unwrap();
            let xml = &result
                .artifacts
                .iter()
                .find(|item| item.extension == "xml")
                .unwrap()
                .data;
            let document = roxmltree::Document::parse(std::str::from_utf8(xml).unwrap()).unwrap();
            let processing: Vec<_> = document
                .descendants()
                .filter(|node| node.has_tag_name((namespace, "OCRProcessing")))
                .collect();
            assert_eq!(processing.len(), 1);
            let processing = processing[0];
            assert_eq!(processing.attribute("ID"), Some("OCR_0"));
            assert!(
                processing
                    .parent()
                    .unwrap()
                    .has_tag_name((namespace, "Description"))
            );
            let software = processing
                .first_element_child()
                .filter(|node| node.has_tag_name((namespace, "ocrProcessingStep")))
                .unwrap()
                .first_element_child()
                .filter(|node| node.has_tag_name((namespace, "processingSoftware")))
                .unwrap();
            let fields: Vec<_> = software
                .children()
                .filter(|node| node.is_element())
                .map(|node| (node.tag_name().name(), node.text().unwrap()))
                .collect();
            let version = version();
            assert_eq!(
                fields,
                [
                    ("softwareName", "Tesseract"),
                    ("softwareVersion", version.as_str())
                ]
            );
            assert_eq!(
                document
                    .descendants()
                    .filter(|node| node.has_tag_name((namespace, "Page")))
                    .count(),
                pages
            );
            assert_eq!(
                result.text,
                if pages == 1 {
                    "HELLO WORLD 12345\n"
                } else {
                    "HELLO WORLD 12345\n\x0cSECOND PAGE 67890\n"
                }
            );
            for artifact in &result.artifacts {
                match artifact.extension {
                    "txt" => assert_eq!(artifact.data, result.text.as_bytes()),
                    "tsv" => assert_eq!(artifact.data, result.tsv.as_bytes()),
                    _ => {}
                }
            }
        }
    }
}

#[test]
fn alto_metadata_counts_toward_the_output_budget() {
    let image = include_bytes!("fixtures/english.png");
    let config = vec!["tessedit_create_alto 1".into()];
    let mut options = Options {
        config: &config,
        ..Options::default()
    };
    let result = recognize(image, &options).unwrap();
    let bytes = result.text.len()
        + result.tsv.len()
        + result.hocr.len()
        + result.diagnostics.len()
        + result
            .artifacts
            .iter()
            .map(|artifact| artifact.data.len())
            .sum::<usize>();
    options.limits = Limits {
        max_output_bytes: bytes,
        ..Limits::default()
    };
    assert!(recognize(image, &options).is_ok());
    options.limits.max_output_bytes -= 1;
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("OCR output byte limit exceeded")
    );
}
