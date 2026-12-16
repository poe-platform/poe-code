#![cfg(feature = "pdf")]
use lopdf::{Document, Object};
use poe_tesseract::{
    Options,
    pdf::{PdfOptions, recognize_pdf},
};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn render(pdf: &[u8]) -> Vec<u8> {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(fs.clone(), ShellOptions::default());
    let result = shell
        .exec_with_options(
            "pdftoppm -singlefile -r 144 /input.pdf /page",
            ExecOptions::default(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    run_fuse_future(read_fuse_file(
        fs.as_ref(),
        b"/page.ppm",
        &Default::default(),
    ))
    .unwrap()
}

#[test]
fn icc_scans_become_searchable_without_changing_the_page() {
    let control = include_bytes!("fixtures/ocr-rgb-control.pdf");
    let expected = render(control);
    for original in [
        control.as_slice(),
        include_bytes!("fixtures/ocr-icc-small.pdf"),
        include_bytes!("fixtures/ocr-icc-rewritten.pdf"),
    ] {
        let result = recognize_pdf(
            original,
            &Options::default(),
            &PdfOptions {
                skip_text: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(result.text.contains("HELLO 4812"), "{}", result.text);
        let output = Document::load_mem(&result.pdf).unwrap();
        assert!(output.extract_text(&[1]).unwrap().contains("HELLO 4812"));
        assert!(
            render(original) == expected,
            "ICC input differs from RGB control"
        );
        assert!(render(&result.pdf) == expected, "OCR changed page pixels");
        let mut input = Document::load_mem(original).unwrap();
        input.prune_objects();
        for (id, object) in &input.objects {
            if let Ok(stream) = object.as_stream() {
                let retained = output.get_object(*id).unwrap().as_stream().unwrap();
                if stream.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image") {
                    // Lossless optimization may change compression, never samples or color metadata.
                    assert_eq!(
                        retained.get_plain_content().unwrap(),
                        stream.get_plain_content().unwrap()
                    );
                    let mut before = stream.dict.clone();
                    let mut after = retained.dict.clone();
                    for key in [b"Length".as_slice(), b"Filter", b"DecodeParms"] {
                        before.remove(key);
                        after.remove(key);
                    }
                    assert_eq!(after, before);
                } else {
                    assert_eq!(retained, stream, "profile or content stream changed");
                }
            }
        }
    }
}

#[test]
fn invalid_icc_profiles_are_rejected() {
    for invalid in ["channels", "signature", "missing"] {
        let mut doc = Document::load_mem(include_bytes!("fixtures/ocr-icc-small.pdf")).unwrap();
        let profile = doc
            .objects
            .values_mut()
            .filter_map(|o| o.as_stream_mut().ok())
            .find(|s| s.dict.has(b"N"))
            .unwrap();
        match invalid {
            "channels" => profile.dict.set("N", 4),
            "signature" => {
                let mut bytes = profile.get_plain_content().unwrap();
                bytes[36..40].copy_from_slice(b"nope");
                profile.set_plain_content(bytes);
            }
            _ => profile.set_plain_content(Vec::new()),
        }
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        assert!(
            recognize_pdf(&bytes, &Options::default(), &PdfOptions::default()).is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn rgb_profile_colorants_are_applied_instead_of_discarded() {
    let mut doc = Document::load_mem(include_bytes!("fixtures/ocr-icc-small.pdf")).unwrap();
    for stream in doc
        .objects
        .values_mut()
        .filter_map(|o| o.as_stream_mut().ok())
    {
        if stream.dict.has(b"N") {
            let mut profile = stream.get_plain_content().unwrap();
            let count = u32::from_be_bytes(profile[128..132].try_into().unwrap()) as usize;
            // Swap red and blue colorant tags: this valid RGB profile maps red to blue.
            for tag in profile[132..132 + 12 * count].as_chunks_mut::<12>().0 {
                if &tag[..4] == b"rXYZ" {
                    tag[..4].copy_from_slice(b"bXYZ");
                } else if &tag[..4] == b"bXYZ" {
                    tag[..4].copy_from_slice(b"rXYZ");
                }
            }
            stream.set_plain_content(profile);
        } else if stream.dict.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Image") {
            let mut pixels = stream.get_plain_content().unwrap();
            for pixel in pixels.as_chunks_mut::<3>().0 {
                pixel.copy_from_slice(&[255, 0, 0]);
            }
            stream.set_plain_content(pixels);
        }
    }
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let ppm = render(&bytes);
    assert_eq!(&ppm[ppm.len() - 3..], &[0, 0, 255]);
}

#[test]
fn icc_ocr_preserves_cancellation_and_output_limits() {
    let input = include_bytes!("fixtures/ocr-icc-small.pdf");
    let cancelled = std::sync::atomic::AtomicBool::new(true);
    let error = recognize_pdf(
        input,
        &Options {
            cancellation: Some(&cancelled),
            ..Default::default()
        },
        &PdfOptions::default(),
    )
    .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
    let error = recognize_pdf(
        input,
        &Options {
            limits: poe_tesseract::Limits {
                max_output_bytes: 1,
                ..Default::default()
            },
            ..Default::default()
        },
        &PdfOptions::default(),
    )
    .unwrap_err();
    assert!(error.contains("output"), "{error}");
}
