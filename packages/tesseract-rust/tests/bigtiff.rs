#![cfg(feature = "pdf")]

use flate2::read::GzDecoder;
use poe_tesseract::{Limits, Options, image_list, recognize, recognize_images};
use std::io::Read;

// Recorded Pillow RGB scans, 1000x260 per page at 300 DPI. Gzip keeps the
// uncompressed TIFF bytes intact; the BE controls contain the same pixels.
const SINGLE: &[u8] = include_bytes!("fixtures/big-single.tif.gz");
const MULTI: &[u8] = include_bytes!("fixtures/big-multi.tif.gz");
const BIG_ENDIAN: &[u8] = include_bytes!("fixtures/big-multi-be.tif.gz");
const CLASSIC_BIG_ENDIAN: &[u8] = include_bytes!("fixtures/classic-multi-be.tif.gz");
const FIRST: &str = "HELLO WORLD\nINVOICE 12345\nTOTAL 67890\n";
const SECOND: &str = "SECOND PAGE\nORDER 24680\nREADY TO SHIP\n";

fn inflate(bytes: &[u8]) -> Vec<u8> {
    let mut result = Vec::new();
    GzDecoder::new(bytes).read_to_end(&mut result).unwrap();
    result
}

#[test]
fn bigtiff_is_an_image_in_both_byte_orders() {
    for compressed in [SINGLE, MULTI, BIG_ENDIAN, CLASSIC_BIG_ENDIAN] {
        assert_eq!(image_list(&inflate(compressed)).unwrap(), None);
    }
}

#[test]
fn bigtiff_preserves_every_page_in_text_layout_and_pdf() {
    let config = ["tessedit_create_pdf 1".into()];
    for (compressed, count) in [
        (SINGLE, 1),
        (MULTI, 2),
        (BIG_ENDIAN, 2),
        (CLASSIC_BIG_ENDIAN, 2),
    ] {
        let result = recognize(
            &inflate(compressed),
            &Options {
                psm: 6,
                config: &config,
                ..Options::default()
            },
        )
        .unwrap();
        assert_eq!(
            result.text,
            if count == 1 {
                FIRST.into()
            } else {
                format!("{FIRST}\u{c}{SECOND}")
            }
        );
        assert_eq!(result.tsv.matches("level\tpage_num").count(), 1);
        assert_eq!(result.hocr.matches("class='ocr_page'").count(), count);
        for page in 1..=count {
            assert!(result.tsv.contains(&format!("1\t{page}\t0\t0\t0\t0\t")));
            assert!(result.hocr.contains(&format!("id='page_{page}'")));
            assert!(result.hocr.contains(&format!("ppageno {}", page - 1)));
        }
        let pdf = result
            .artifacts
            .iter()
            .find(|artifact| artifact.extension == "pdf")
            .unwrap();
        let doc = lopdf::Document::load_mem(&pdf.data).unwrap();
        assert_eq!(doc.get_pages().len(), count);
        for (page, expected) in [(1, FIRST), (2, SECOND)].into_iter().take(count) {
            assert_eq!(
                doc.extract_text(&[page])
                    .unwrap()
                    .split_whitespace()
                    .collect::<Vec<_>>(),
                expected.split_whitespace().collect::<Vec<_>>()
            );
        }
    }
}

#[test]
fn image_lists_traverse_bigtiff_after_a_png() {
    let png = include_bytes!("fixtures/english.png").as_slice();
    let bigtiff = inflate(MULTI);
    let result = recognize_images(
        &[png, &bigtiff],
        &Options {
            psm: 6,
            ..Options::default()
        },
    )
    .unwrap();
    assert_eq!(
        result.text,
        format!("HELLO WORLD 12345\n\u{c}{FIRST}\u{c}{SECOND}")
    );
    assert!(result.tsv.contains("1\t3\t0\t0\t0\t0\t"));
}

#[test]
fn bigtiff_keeps_document_byte_pixel_and_output_limits() {
    let bytes = inflate(MULTI);
    let first = recognize(
        &inflate(SINGLE),
        &Options {
            psm: 6,
            ..Options::default()
        },
    )
    .unwrap();
    let first_output = first.text.len()
        + first.tsv.len()
        + first.hocr.len()
        + first.diagnostics.len()
        + first
            .artifacts
            .iter()
            .map(|artifact| artifact.data.len())
            .sum::<usize>();
    for (limits, message) in [
        (
            Limits {
                max_input_bytes: bytes.len() - 1,
                ..Limits::default()
            },
            "input byte limit",
        ),
        (
            Limits {
                max_pixels: 1000 * 260 * 2 - 1,
                ..Limits::default()
            },
            "pixel limit",
        ),
        (
            Limits {
                max_output_bytes: first_output,
                ..Limits::default()
            },
            "output byte limit",
        ),
    ] {
        let error = recognize(
            &bytes,
            &Options {
                psm: 6,
                limits,
                ..Options::default()
            },
        )
        .unwrap_err();
        assert!(error.contains(message), "{error}");
    }
}

#[test]
fn invalid_bigtiff_directories_fail_without_a_successful_prefix() {
    let bytes = inflate(MULTI);
    let first = u64::from_le_bytes(bytes[8..16].try_into().unwrap()) as usize;
    let tags = u64::from_le_bytes(bytes[first..first + 8].try_into().unwrap()) as usize;
    let next = first + 8 + tags * 20;
    let second = u64::from_le_bytes(bytes[next..next + 8].try_into().unwrap()) as usize;
    for offset in [first as u64, (1u64 << 32) + first as u64] {
        let mut corrupt = bytes.clone();
        corrupt[next..next + 8].copy_from_slice(&offset.to_le_bytes());
        assert!(recognize(&corrupt, &Options::default()).is_err());
    }
    for length in [8, 15, second + 8] {
        assert!(recognize(&bytes[..length], &Options::default()).is_err());
    }
    for (position, value) in [(4, 4), (6, 1)] {
        let mut corrupt = bytes.clone();
        corrupt[position] = value;
        assert!(recognize(&corrupt, &Options::default()).is_err());
    }
}
