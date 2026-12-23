use poe_tesseract::{Limits, Options, recognize};

#[test]
fn alto_preserves_and_escapes_the_input_operand_with_or_without_page_xml() {
    let image = include_bytes!("fixtures/english.png");
    // Recorded Tesseract 5.3.4 ALTO control and 5.5.2 altorenderer.cpp:
    // sourceImageInformation/fileName contains the input operand.
    for (input_name, escaped, page) in [
        (Some("scan.png"), "scan.png", false),
        (Some("label.png"), "label.png", false),
        (Some("scan.png"), "scan.png", true),
        (
            Some("./scán & <copy> \"one\" 'two'.png"),
            "./scán &amp; &lt;copy&gt; &quot;one&quot; &apos;two&apos;.png",
            true,
        ),
        (None, "", false),
    ] {
        let config = vec![format!(
            "tessedit_create_alto 1\ntessedit_create_page_xml {}\ntessedit_create_txt 1\ntessedit_create_tsv 1",
            u8::from(page)
        )];
        let result = recognize(
            image,
            &Options {
                input_name,
                dpi: Some(300),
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
        let xml = String::from_utf8_lossy(artifact("xml"));
        assert!(
            xml.contains(&format!(
                "<sourceImageInformation><fileName>{escaped}</fileName></sourceImageInformation>"
            )),
            "{xml}"
        );
        assert!(xml.contains("CONTENT=\"HELLO\""));
        assert!(xml.ends_with("</Layout></alto>\n"));
        assert_eq!(result.text, "HELLO WORLD 12345\n");
        assert_eq!(artifact("txt"), result.text.as_bytes());
        assert_eq!(artifact("tsv"), result.tsv.as_bytes());
        assert_eq!(result.artifacts.len(), if page { 4 } else { 3 });
        if page {
            let xml = String::from_utf8_lossy(artifact("page.xml"));
            assert!(xml.contains(&format!("imageFilename=\"{escaped}\"")));
            assert!(xml.contains("HELLO WORLD 12345"));
            assert!(xml.ends_with("</Page>\n</PcGts>\n"));
        }
    }
}

#[test]
fn escaped_alto_filename_counts_toward_the_shared_output_budget() {
    let image = include_bytes!("fixtures/english.png");
    let config = vec!["tessedit_create_alto 1".into()];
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
