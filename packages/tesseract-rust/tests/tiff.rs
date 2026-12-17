use image::RgbImage;
use poe_tesseract::{Limits, Options, recognize};
use std::{io::Cursor, sync::atomic::AtomicBool};
use tiff::encoder::{TiffEncoder, colortype::RGB8};

const FIRST: &[u8] = include_bytes!("fixtures/english.png");
const SECOND: &[u8] = include_bytes!("fixtures/second-page.png");

fn pages() -> [RgbImage; 2] {
    [FIRST, SECOND].map(|bytes| image::load_from_memory(bytes).unwrap().into_rgb8())
}

fn encode(pages: &[RgbImage]) -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    let mut encoder = TiffEncoder::new(&mut bytes).unwrap();
    for page in pages {
        encoder
            .write_image::<RGB8>(page.width(), page.height(), page.as_raw())
            .unwrap();
    }
    bytes.into_inner()
}

#[test]
fn every_tiff_page_reaches_text_tsv_and_hocr_in_source_order() {
    let pages = pages();
    // Compare rendering at one explicit DPI: re-encoding pixels drops PNG metadata.
    let options = Options {
        dpi: Some(300),
        ..Options::default()
    };
    let first = recognize(FIRST, &options).unwrap();
    let second = recognize(SECOND, &options).unwrap();
    assert!(first.text.contains("HELLO WORLD 12345"), "{}", first.text);
    assert!(second.text.contains("SECOND PAGE 67890"), "{}", second.text);
    for (page, control) in pages.iter().zip([&first, &second]) {
        let single = recognize(&encode(std::slice::from_ref(page)), &options).unwrap();
        assert_eq!(single.text, control.text);
        assert_eq!(single.tsv, control.tsv);
        assert_eq!(single.hocr, control.hocr);
    }
    let result = recognize(&encode(&pages), &options).unwrap();
    assert_eq!(result.text, format!("{}\u{c}{}", first.text, second.text));
    assert_eq!(result.tsv.matches("level\tpage_num").count(), 1);
    assert!(result.tsv.contains("1\t1\t0\t0\t0\t0\t"));
    assert!(result.tsv.contains("1\t2\t0\t0\t0\t0\t"));
    assert!(
        result
            .tsv
            .lines()
            .any(|line| line.starts_with("5\t2\t") && line.ends_with("SECOND"))
    );
    assert_eq!(result.hocr.matches("class='ocr_page'").count(), 2);
    assert!(result.hocr.contains("id='page_1'"));
    assert!(result.hocr.contains("id='page_2'"));
    assert!(result.hocr.contains("ppageno 1"));
}

#[test]
fn tiff_pixel_and_output_limits_cover_the_whole_document() {
    let pages = pages();
    let bytes = encode(&pages);
    let first = recognize(FIRST, &Options::default()).unwrap();
    for limits in [
        Limits {
            max_pixels: pages
                .iter()
                .map(|p| p.width() as usize * p.height() as usize)
                .sum::<usize>()
                - 1,
            ..Limits::default()
        },
        Limits {
            max_output_bytes: first.text.len() + first.tsv.len() + first.hocr.len(),
            ..Limits::default()
        },
    ] {
        let error = recognize(
            &bytes,
            &Options {
                limits,
                ..Options::default()
            },
        )
        .unwrap_err();
        assert!(error.contains("limit exceeded"), "{error}");
    }
}

#[test]
fn corrupt_later_tiff_page_cannot_return_a_successful_prefix() {
    let pages = pages();
    let mut bytes = encode(&pages);
    bytes.truncate(bytes.len() - 4);
    assert!(recognize(&bytes, &Options::default()).is_err());
}

#[test]
fn blank_tiff_pages_still_have_boundaries_and_numbering() {
    let blank = RgbImage::from_pixel(100, 100, image::Rgb([255, 255, 255]));
    let result = recognize(&encode(&[blank.clone(), blank]), &Options::default()).unwrap();
    assert_eq!(result.text, "\u{c}");
    assert_eq!(result.tsv.lines().count(), 3);
    assert!(result.tsv.contains("1\t2\t0\t0\t0\t0\t"));
    assert_eq!(result.hocr.matches("class='ocr_page'").count(), 2);
}

#[test]
fn cancelled_or_expired_tiff_documents_return_no_result() {
    let bytes = encode(&pages());
    let cancelled = AtomicBool::new(true);
    let error = recognize(
        &bytes,
        &Options {
            cancellation: Some(&cancelled),
            ..Options::default()
        },
    )
    .unwrap_err();
    assert_eq!(error, "OCR cancelled");
    let error = recognize(
        &bytes,
        &Options {
            limits: Limits {
                timeout_ms: 1,
                ..Limits::default()
            },
            ..Options::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("deadline"), "{error}");
}

#[test]
fn cyclic_tiff_directories_are_rejected() {
    let mut bytes = encode(&pages());
    // The encoder writes little-endian TIFF. Link the first directory to itself.
    assert_eq!(&bytes[..4], b"II*\0");
    let first = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let tags = u16::from_le_bytes(bytes[first..first + 2].try_into().unwrap()) as usize;
    let next = first + 2 + tags * 12;
    bytes[next..next + 4].copy_from_slice(&(first as u32).to_le_bytes());
    assert!(recognize(&bytes, &Options::default()).is_err());
}

#[test]
fn image_list_uses_the_same_document_rendering_and_limits_as_tiff() {
    // Compare rendering at one explicit DPI: re-encoding pixels drops PNG metadata.
    let options = Options {
        dpi: Some(300),
        ..Options::default()
    };
    let list = poe_tesseract::recognize_images(&[FIRST, SECOND], &options).unwrap();
    let tiff = recognize(&encode(&pages()), &options).unwrap();
    assert_eq!(list.text, tiff.text);
    assert_eq!(list.tsv, tiff.tsv);
    assert_eq!(list.hocr, tiff.hocr);
    let mixed = poe_tesseract::recognize_images(&[&encode(&pages()), FIRST], &options).unwrap();
    assert_eq!(
        mixed.text,
        format!(
            "{}\u{c}{}",
            tiff.text,
            recognize(FIRST, &options).unwrap().text
        )
    );
    for limits in [
        Limits {
            max_input_bytes: FIRST.len() + SECOND.len() - 1,
            ..Limits::default()
        },
        Limits {
            max_pixels: pages()[0].width() as usize * pages()[0].height() as usize,
            ..Limits::default()
        },
        Limits {
            max_output_bytes: list.text.len() + list.tsv.len() + list.hocr.len() - 1,
            ..Limits::default()
        },
    ] {
        assert!(
            poe_tesseract::recognize_images(
                &[FIRST, SECOND],
                &Options {
                    limits,
                    ..Options::default()
                }
            )
            .unwrap_err()
            .contains("limit exceeded")
        );
    }
    assert!(poe_tesseract::recognize_images(&[FIRST, b"invalid"], &options).is_err());
}

#[test]
fn image_list_detection_preserves_binary_images_and_ascii_pnm() {
    for bytes in [FIRST, b"P3\n1 1\n255\n255 255 255\n"] {
        assert_eq!(poe_tesseract::image_list(bytes).unwrap(), None);
    }
    assert_eq!(
        poe_tesseract::image_list(b"first.png\r\nsecond page.png\r\n")
            .unwrap()
            .unwrap(),
        ["first.png", "second page.png"]
    );
    assert!(poe_tesseract::image_list(b"").is_err());
    assert!(poe_tesseract::image_list(b"first.png\n\nsecond.png").is_err());
    assert!(poe_tesseract::image_list(b"\0bad").is_err());
}
