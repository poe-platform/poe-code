#![cfg(feature = "pdf")]
use lopdf::{Document, Object};
use poe_tesseract::{
    Options,
    pdf::{PdfOptions, recognize_pdf},
};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn scaled_rotated_scan_retains_geometry_pixels_and_fitted_text() {
    let input = include_bytes!("fixtures/crop-userunit.pdf");
    let result = recognize_pdf(
        input,
        &Options {
            // The 400-DPI MediaBox with UserUnit 1.5 is 33 million pixels.
            // Its PNG working buffers exceed the default 640 MB allowance.
            limits: poe_tesseract::Limits {
                max_pixels: 60_000_000,
                ..Default::default()
            },
            ..Default::default()
        },
        &PdfOptions {
            redo_ocr: true,
            rotate_pages: true,
            rotate_pages_threshold: 0.,
            output_type: "pdf".into(),
            ..Default::default()
        },
    )
    .unwrap();
    let original = Document::load_mem(input).unwrap();
    let output = Document::load_mem(&result.pdf).unwrap();
    let page = original.get_pages()[&1];
    for key in [b"MediaBox".as_slice(), b"CropBox", b"Rotate", b"UserUnit"] {
        assert_eq!(
            output.get_dictionary(page).unwrap().get(key).unwrap(),
            original.get_dictionary(page).unwrap().get(key).unwrap()
        );
    }
    let text = output.extract_text(&[1]).unwrap();
    for word in ["GEOM-00631", "QA-00631", "129.60"] {
        assert_eq!(text.matches(word).count(), 1, "{text}");
    }
    assert!(text.contains("OFF-CROP DECOY Invoice GEOM-99999 Total 999.99"));
    let overlay = output.get_page_contents(page).last().copied().unwrap();
    let content = output
        .get_object(overlay)
        .unwrap()
        .as_stream()
        .unwrap()
        .get_plain_content()
        .unwrap();
    for operation in lopdf::content::Content::decode(&content)
        .unwrap()
        .operations
    {
        if operation.operator == "Tm" {
            assert_eq!(
                operation.operands[..4]
                    .iter()
                    .map(|v| v.as_float().unwrap())
                    .collect::<Vec<_>>(),
                [0., 1., -1., 0.],
                "OCR glyphs must follow +Y in raw PDF coordinates"
            );
        }
    }
    for (id, object) in &original.objects {
        if let Ok(stream) = object.as_stream()
            && stream.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image")
        {
            assert_eq!(
                output
                    .get_object(*id)
                    .unwrap()
                    .as_stream()
                    .unwrap()
                    .get_plain_content()
                    .unwrap(),
                stream.get_plain_content().unwrap()
            );
        }
    }
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (b"/input.pdf".as_slice(), input.as_slice()),
        (b"/output.pdf", result.pdf.as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(fs.clone(), ShellOptions::default());
    for name in ["input", "output"] {
        let rendered = shell
            .exec_with_options(
                &format!("pdftoppm -singlefile -r 72 /{name}.pdf /{name}"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(rendered.exit_code, 0, "{}", rendered.stderr);
    }
    let before = run_fuse_future(read_fuse_file(
        fs.as_ref(),
        b"/input.ppm",
        &Default::default(),
    ))
    .unwrap();
    let after = run_fuse_future(read_fuse_file(
        fs.as_ref(),
        b"/output.ppm",
        &Default::default(),
    ))
    .unwrap();
    assert!(before == after, "OCR changed rendered pixels");
    let bounds = shell
        .exec_with_options("pdftotext -bbox /output.pdf -", ExecOptions::default())
        .unwrap();
    assert_eq!(bounds.exit_code, 0, "{}", bounds.stderr);
    let xml = roxmltree::Document::parse_with_options(
        &bounds.stdout,
        roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        },
    )
    .unwrap();
    // Recorded MuPDF bounds from the aligned and short reference PDFs:
    // [left edge, right edge, vertical center], in physical display points.
    for (text, aligned, short) in [
        (
            "GEOM-00631",
            [139.044, 297.4015, 122.94141],
            [129.12598, 277.18196, 121.938],
        ),
        (
            "QA-00631",
            [150.564, 270.85755, 167.94141],
            [137.55597, 246.94794, 169.938],
        ),
        (
            "129.60",
            [113.36401, 197.32155, 437.94142],
            [104.195987, 177.58795, 436.938],
        ),
    ] {
        let words: Vec<_> = xml
            .descendants()
            .filter(|n| n.has_tag_name("word") && n.text() == Some(text))
            .collect();
        assert_eq!(words.len(), 1);
        let value = |key| words[0].attribute(key).unwrap().parse::<f64>().unwrap();
        // pdftotext reports rotated MediaBox coordinates in raw PDF units.
        // Apply the CropBox origin and UserUnit to get display coordinates.
        let actual = [
            (value("xMin") - 120.) * 1.5,
            (value("xMax") - 120.) * 1.5,
            ((value("yMin") + value("yMax")) / 2. - 80.) * 1.5,
        ];
        assert!(
            actual.iter().zip(aligned).all(|(a, b)| (a - b).abs() <= 8.),
            "{text}: {actual:?} vs aligned {aligned:?}"
        );
        assert!(
            actual.iter().zip(short).any(|(a, b)| (a - b).abs() > 8.),
            "{text}: incorrectly matches short highlights {short:?}"
        );
    }
}

#[test]
fn scaled_pages_keep_scan_resolution_and_apply_physical_pixel_limits() {
    for unit in [0.5, 1., 1.5, 2.] {
        let mut doc = Document::load_mem(include_bytes!("fixtures/scanned.pdf")).unwrap();
        let page = doc.get_pages()[&1];
        let value = doc.add_object(Object::Real(unit));
        doc.get_dictionary_mut(page).unwrap().set("UserUnit", value);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        for oversample in [0, 144] {
            let result = recognize_pdf(
                &bytes,
                &Options::default(),
                &PdfOptions {
                    force_ocr: true,
                    oversample,
                    output_type: "pdf".into(),
                    ..Default::default()
                },
            )
            .unwrap();
            assert!(result.text.contains("HELLO WORLD"));
            let output = Document::load_mem(&result.pdf).unwrap();
            let image = output
                .objects
                .values()
                .filter_map(|o| o.as_stream().ok())
                .find(|s| s.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image"))
                .unwrap();
            let expected = if oversample == 0 {
                1200
            } else {
                (2400. * unit).max(1200.) as i64
            };
            assert_eq!(
                image.dict.get(b"Width").unwrap().as_i64().unwrap(),
                expected,
                "unit {unit}, oversample {oversample}"
            );
        }
        let error = recognize_pdf(
            &bytes,
            &Options {
                limits: poe_tesseract::Limits {
                    max_pixels: if unit == 2. { 2_000_000 } else { 100 },
                    ..Default::default()
                },
                ..Options::default()
            },
            &PdfOptions {
                oversample: 144,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(error, "PDF page pixel limit exceeded");
    }
}
