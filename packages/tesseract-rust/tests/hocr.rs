use poe_tesseract::{Limits, Options, recognize};

// Tesseract 5.5.2 src/api/hocrrenderer.cpp, BeginDocumentHandler/EndDocumentHandler.
const HEADER: &str = concat!(
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n",
    "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\"\n",
    "    \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">\n",
    "<html xmlns=\"http://www.w3.org/1999/xhtml\" xml:lang=\"en\" lang=\"en\">\n",
    " <head>\n  <title></title>\n",
    "  <meta http-equiv=\"Content-Type\" content=\"text/html;charset=utf-8\"/>\n",
    "  <meta name='ocr-system' content='tesseract 5.5.2' />\n",
    "  <meta name='ocr-capabilities' content='ocr_page ocr_carea ocr_par ocr_line ocrx_word ocrp_dir ocrp_lang ocrp_wconf'/>\n",
    " </head>\n <body>\n",
);
const FOOTER: &str = " </body>\n</html>\n";

#[test]
fn hocr_is_one_cli_document_with_all_pages_and_metadata() {
    let config =
        vec!["tessedit_create_hocr 1\ntessedit_create_txt 1\ntessedit_create_tsv 1".into()];
    for (image, pages) in [
        (include_bytes!("fixtures/english.png").as_slice(), 1),
        (include_bytes!("fixtures/two-pages.tiff").as_slice(), 2),
    ] {
        let result = recognize(
            image,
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
        assert_eq!(
            String::from_utf8_lossy(artifact("hocr")),
            format!("{HEADER}{}{FOOTER}", result.hocr)
        );
        assert_eq!(result.hocr.matches("class='ocr_page'").count(), pages);
        assert!(result.hocr.contains("HELLO"));
        assert_eq!(artifact("txt"), result.text.as_bytes());
        assert_eq!(artifact("tsv"), result.tsv.as_bytes());
        if pages == 2 {
            assert!(result.hocr.find("HELLO").unwrap() < result.hocr.find("SECOND").unwrap());
        }
    }
}

#[test]
fn hocr_document_envelope_counts_toward_output_limit() {
    let image = include_bytes!("fixtures/english.png");
    let config =
        vec!["tessedit_create_hocr 1\ntessedit_create_txt 1\ntessedit_create_tsv 1".into()];
    let result = recognize(
        image,
        &Options {
            config: &config,
            ..Options::default()
        },
    )
    .unwrap();
    let bytes = result.text.len()
        + result.tsv.len()
        + result.hocr.len()
        + result.diagnostics.len()
        + result
            .artifacts
            .iter()
            .map(|item| item.data.len())
            .sum::<usize>();
    for (limit, succeeds) in [(bytes, true), (bytes - 1, false)] {
        let result = recognize(
            image,
            &Options {
                config: &config,
                limits: Limits {
                    max_output_bytes: limit,
                    ..Limits::default()
                },
                ..Options::default()
            },
        );
        if succeeds {
            assert!(result.is_ok(), "{result:?}");
        } else {
            assert!(
                result
                    .unwrap_err()
                    .contains("OCR output byte limit exceeded")
            );
        }
    }
}
