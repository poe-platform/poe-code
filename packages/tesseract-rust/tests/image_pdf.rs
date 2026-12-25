#![cfg(feature = "image-pdf")]

use poe_tesseract::{Limits, Options, image_pdf::recognize_png};

const PNG: &[u8] = include_bytes!("../../safe-bash-rust/tests/fixtures/tesseract-line.png");

#[test]
fn searchable_pdf_retains_pixels_and_physical_page_size() {
    let pdf = recognize_png(
        PNG,
        &Options {
            dpi: Some(300),
            psm: 7,
            ..Default::default()
        },
    )
    .unwrap();
    let doc = lopdf::Document::load_mem(&pdf).unwrap();
    assert_eq!(doc.get_pages().len(), 1);
    let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
    let bounds = page.get(b"MediaBox").unwrap().as_array().unwrap();
    assert!((bounds[2].as_float().unwrap() - 264.).abs() < 0.001);
    assert!((bounds[3].as_float().unwrap() - 28.8).abs() < 0.001);
    let scans: Vec<_> = doc
        .objects
        .values()
        .filter_map(|object| object.as_stream().ok())
        .filter(|stream| {
            stream
                .dict
                .get(b"Subtype")
                .and_then(lopdf::Object::as_name)
                .ok()
                == Some(b"Image")
        })
        .collect();
    assert_eq!(scans.len(), 1);
    let pixels = image::load_from_memory(PNG).unwrap().into_rgb8().into_raw();
    assert_eq!(scans[0].get_plain_content().unwrap(), pixels);
    assert_eq!(
        doc.extract_text(&[1])
            .unwrap()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" "),
        "SAFE BASH AUDIT 123"
    );
}

#[test]
fn rejects_invalid_input_limits_and_cancellation() {
    for (bytes, options, message) in [
        (
            b"not PNG".as_slice(),
            Options {
                dpi: Some(300),
                ..Default::default()
            },
            "PNG",
        ),
        (
            &PNG[..12],
            Options {
                dpi: Some(300),
                ..Default::default()
            },
            "image",
        ),
        (PNG, Options::default(), "resolution"),
        (
            PNG,
            Options {
                dpi: Some(0),
                ..Default::default()
            },
            "resolution",
        ),
        (
            PNG,
            Options {
                dpi: Some(300),
                limits: Limits {
                    max_input_bytes: 1,
                    ..Default::default()
                },
                ..Default::default()
            },
            "input byte limit",
        ),
        (
            PNG,
            Options {
                dpi: Some(300),
                limits: Limits {
                    max_pixels: 1,
                    ..Default::default()
                },
                ..Default::default()
            },
            "pixel limit",
        ),
        (
            PNG,
            Options {
                dpi: Some(300),
                limits: Limits {
                    max_output_bytes: 1024,
                    ..Default::default()
                },
                ..Default::default()
            },
            "output byte limit",
        ),
        (
            PNG,
            Options {
                dpi: Some(300),
                limits: Limits {
                    timeout_ms: 0,
                    ..Default::default()
                },
                ..Default::default()
            },
            "deadline",
        ),
    ] {
        let error = recognize_png(bytes, &options).unwrap_err();
        assert!(error.contains(message), "{error}");
    }
    let checks = std::sync::atomic::AtomicUsize::new(0);
    let cancel = || checks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) >= 2;
    let error = recognize_png(
        PNG,
        &Options {
            dpi: Some(300),
            cancellation_check: Some(&cancel),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("cancel"), "{error}");
    assert!(checks.load(std::sync::atomic::Ordering::Relaxed) > 2);
}
