use poe_tesseract::{Limits, Options, recognize};

#[test]
fn page_xml_preserves_and_escapes_the_input_name() {
    let image = include_bytes!("fixtures/english.png");
    // Tesseract 5.5.2 pagerenderer.cpp uses GetInputName for imageFilename.
    // The same recorded image must retain its operand when renamed.
    for (input_name, escaped, alto) in [
        (Some("scan.png"), "scan.png", false),
        (Some("label.png"), "label.png", false),
        (Some("scan.png"), "scan.png", true),
        (
            Some("./scán & <copy> \"one\" 'two'.png"),
            "./scán &amp; &lt;copy&gt; &quot;one&quot; &apos;two&apos;.png",
            true,
        ),
        (
            Some("line\tbreak\nreturn\r.png"),
            "line&#9;break&#10;return&#13;.png",
            false,
        ),
        (None, "image", false),
        (Some(""), "image", false),
    ] {
        let config = vec![format!(
            "tessedit_create_page_xml 1\ntessedit_create_alto {}\ntessedit_create_txt 1\ntessedit_create_tsv 1",
            u8::from(alto)
        )];
        let options = Options {
            input_name,
            dpi: Some(300),
            config: &config,
            ..Options::default()
        };
        let result = recognize(image, &options).unwrap();
        let artifact = |extension| {
            &result
                .artifacts
                .iter()
                .find(|item| item.extension == extension)
                .unwrap()
                .data
        };
        let xml = String::from_utf8_lossy(artifact("page.xml"));
        assert!(
            xml.contains(&format!("imageFilename=\"{escaped}\"")),
            "{xml}"
        );
        assert!(xml.contains("HELLO WORLD 12345"));
        assert!(xml.ends_with("</Page>\n</PcGts>\n"));
        assert_eq!(result.text, "HELLO WORLD 12345\n");
        assert_eq!(artifact("txt"), result.text.as_bytes());
        assert_eq!(artifact("tsv"), result.tsv.as_bytes());
        assert_eq!(result.artifacts.len(), if alto { 4 } else { 3 });
        if alto {
            let xml = String::from_utf8_lossy(artifact("xml"));
            assert!(xml.contains("CONTENT=\"HELLO\""));
            assert!(xml.ends_with("</Layout></alto>\n"));
        }
    }
}

#[test]
fn escaped_page_filename_counts_toward_the_shared_output_budget() {
    let image = include_bytes!("fixtures/english.png");
    let config = vec!["tessedit_create_page_xml 1".into()];
    let mut options = Options {
        input_name: Some("./scán & <copy>.png"),
        config: &config,
        dpi: Some(300),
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
            .map(|item| item.data.len())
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
            .contains("output byte limit")
    );
}

#[test]
fn page_rendering_does_not_change_the_name_on_later_tiff_pages() {
    let config = vec!["tessedit_create_page_xml 1\ntessedit_create_hocr 1".into()];
    let result = recognize(
        include_bytes!("fixtures/two-pages.tiff"),
        &Options {
            input_name: Some("scan & labels.tiff"),
            dpi: Some(300),
            config: &config,
            ..Options::default()
        },
    )
    .unwrap();
    let page = result
        .artifacts
        .iter()
        .find(|item| item.extension == "page.xml")
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&page.data)
            .matches("imageFilename=\"scan &amp; labels.tiff\"")
            .count(),
        2
    );
    assert_eq!(
        result
            .hocr
            .matches("image \"scan &amp; labels.tiff\";")
            .count(),
        2
    );
}
