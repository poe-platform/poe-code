use image::{Rgb, RgbImage, imageops};
use poe_tesseract::{Options, recognize};
use std::io::Cursor;

const PAGES: [&[u8]; 4] = [
    include_bytes!("fixtures/framed-1.png"),
    include_bytes!("fixtures/framed-2.png"),
    include_bytes!("fixtures/framed-3.png"),
    include_bytes!("fixtures/framed-4.png"),
];

#[test]
fn automatic_and_sparse_recognition_retain_isolated_framed_digits() {
    for psm in [3, 11] {
        for (index, image) in PAGES.iter().enumerate() {
            let result = recognize(
                image,
                &Options {
                    psm,
                    ..Options::default()
                },
            )
            .unwrap();
            let digit = (index + 1).to_string();
            let hits: Vec<_> = result
                .tsv
                .lines()
                .filter(|row| {
                    let cells: Vec<_> = row.split('\t').collect();
                    cells.len() == 12
                        && cells[0] == "5"
                        && cells[11] == digit
                        && cells[6].parse::<u32>().unwrap() >= 440
                        && cells[6].parse::<u32>().unwrap() + cells[8].parse::<u32>().unwrap()
                            <= 500
                        && cells[7].parse::<u32>().unwrap() >= 590
                        && cells[7].parse::<u32>().unwrap() + cells[9].parse::<u32>().unwrap()
                            <= 700
                })
                .collect();
            assert_eq!(hits.len(), 1, "PSM {psm}, page {digit}: {}", result.text);
            assert!(
                result
                    .text
                    .contains("Synthetic packet; preserve every page and original scan.")
            );
            assert_eq!(result.text.matches("Record QA-").count(), 1);
            assert!(result.hocr.contains(&format!(">{digit}</span>")));
        }
    }
}

fn png(image: &RgbImage) -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    bytes.into_inner()
}

fn frame() -> RgbImage {
    let mut image = RgbImage::from_pixel(350, 260, Rgb([255; 3]));
    for y in 20..240 {
        for x in 20..330 {
            if !(23..327).contains(&x) || !(23..237).contains(&y) {
                image.put_pixel(x, y, Rgb([0; 3]));
            }
        }
    }
    image
}

#[test]
fn moved_digits_are_recovered_once_without_assuming_page_coordinates() {
    for (index, bytes) in PAGES.iter().enumerate() {
        let source = image::load_from_memory(bytes).unwrap().into_rgb8();
        let glyph = imageops::crop_imm(&source, 440, 590, 60, 110).to_image();
        let mut image = frame();
        let (x, y) = (40 + index as u32 * 45, 35 + index as u32 * 20);
        imageops::overlay(&mut image, &glyph, x.into(), y.into());
        let result = recognize(&png(&image), &Options::default()).unwrap();
        assert_eq!(result.text.trim(), (index + 1).to_string());
        let words: Vec<_> = result
            .tsv
            .lines()
            .filter(|row| row.starts_with("5\t") && !row.ends_with("\t "))
            .collect();
        assert_eq!(words.len(), 1, "{}", result.tsv);
        let cells: Vec<_> = words[0].split('\t').collect();
        assert!(cells[6].parse::<u32>().unwrap() >= x);
        assert!(cells[7].parse::<u32>().unwrap() >= y);
    }
}

#[test]
fn empty_frames_and_graphics_do_not_create_digits() {
    for shape in 0..5 {
        let mut image = frame();
        for y in 100_i32..150 {
            for x in 140_i32..190 {
                let ink = match shape {
                    1 => x < 146,                                              // solid vertical bar
                    2 => (x - 165).pow(2) + (y - 125).pow(2) < 400,            // filled disk
                    3 => (x - 165).abs() < 3 || (y - 125).abs() < 3,           // cross
                    4 => !(145..185).contains(&x) || !(105..145).contains(&y), // empty nested frame
                    _ => false,
                };
                if ink {
                    image.put_pixel(x as u32, y as u32, Rgb([0; 3]));
                }
            }
        }
        let result = recognize(&png(&image), &Options::default()).unwrap();
        assert!(
            !result.text.chars().any(char::is_numeric),
            "shape {shape}: {}",
            result.text
        );
        assert!(!result.hocr.contains("recovered_"));
    }
}

#[test]
fn explicit_segmentation_and_character_restrictions_are_preserved() {
    let result = recognize(
        PAGES[0],
        &Options {
            psm: 6,
            ..Options::default()
        },
    )
    .unwrap();
    assert!(!result.hocr.contains("recovered_"));
    let config = vec!["tessedit_char_blacklist 1234".into()];
    let result = recognize(
        PAGES[0],
        &Options {
            config: &config,
            ..Options::default()
        },
    )
    .unwrap();
    assert!(!result.hocr.contains("recovered_"));
}

#[test]
fn recovery_retains_an_explicit_orientation_model() {
    let models = [poe_tesseract::Model {
        language: "osd",
        data: poe_tesseract::OSD,
    }];
    let result = recognize(
        PAGES[0],
        &Options {
            psm: 1,
            sublanguages: &models,
            ..Options::default()
        },
    )
    .unwrap();
    assert!(result.hocr.contains("recovered_"));
    assert!(result.text.ends_with("\n1\n"));
}

#[test]
fn recovered_words_obey_the_combined_output_budget() {
    let result = recognize(PAGES[0], &Options::default()).unwrap();
    let size = result.text.len()
        + result.tsv.len()
        + result.hocr.len()
        + result.diagnostics.len()
        + result.artifacts.iter().map(|a| a.data.len()).sum::<usize>();
    for (max_output_bytes, succeeds) in [(size, true), (size - 1, false)] {
        let result = recognize(
            PAGES[0],
            &Options {
                limits: poe_tesseract::Limits {
                    max_output_bytes,
                    ..Default::default()
                },
                ..Options::default()
            },
        );
        if succeeds {
            assert!(result.is_ok());
        } else {
            assert!(result.unwrap_err().contains("output byte limit"));
        }
    }
}

#[test]
fn recovered_digits_are_in_every_requested_text_renderer() {
    for (config, extension, marker) in [
        ("tessedit_create_alto", "xml", "CONTENT='1'"),
        (
            "tessedit_create_page_xml",
            "page.xml",
            "<Unicode>1</Unicode>",
        ),
        ("tessedit_create_boxfile", "box", "1 454 630 474 675 0\n"),
        ("tessedit_create_lstmbox", "box", "1 454 630 474 675 0\n"),
        (
            "tessedit_create_wordstrbox",
            "box",
            "WordStr 454 630 474 675 0 #1 \n\t 475 630 479 675 0\n",
        ),
        ("tessedit_write_unlv", "unlv", "\n1\n"),
    ] {
        let config = vec![format!("{config} 1")];
        let result = recognize(
            PAGES[0],
            &Options {
                config: &config,
                ..Options::default()
            },
        )
        .unwrap();
        let artifact = result
            .artifacts
            .iter()
            .find(|a| a.extension == extension)
            .unwrap();
        let output = String::from_utf8_lossy(&artifact.data);
        assert!(output.contains(marker), "{extension}: {output}");
    }
}

#[cfg(feature = "pdf")]
#[test]
fn searchable_pdf_retains_the_scan_and_framed_digit_locations() {
    use lopdf::{Document, Object, content::Content};
    use poe_tesseract::pdf::{PdfOptions, recognize_pdf};
    let input = include_bytes!("fixtures/framed.pdf");
    let original = Document::load_mem(input).unwrap();
    for psm in [3, 11] {
        let result = recognize_pdf(
            input,
            &Options {
                psm,
                ..Options::default()
            },
            &PdfOptions {
                output_type: "pdf".into(),
                ..PdfOptions::default()
            },
        )
        .unwrap();
        let mut doc = Document::load_mem(&result.pdf).unwrap();
        assert_eq!(doc.get_pages().len(), 1);
        assert_eq!(
            doc.trailer.get(b"Info").unwrap(),
            original.trailer.get(b"Info").unwrap()
        );
        for (id, object) in &original.objects {
            if let Ok(stream) = object.as_stream()
                && stream
                    .dict
                    .get(b"Subtype")
                    .ok()
                    .and_then(|v| v.as_name().ok())
                    == Some(b"Image")
            {
                let after = doc.get_object(*id).unwrap().as_stream().unwrap();
                assert_eq!(
                    after.get_plain_content().unwrap(),
                    stream.get_plain_content().unwrap()
                );
                for key in [
                    b"Width".as_slice(),
                    b"Height",
                    b"ColorSpace",
                    b"BitsPerComponent",
                ] {
                    assert_eq!(after.dict.get(key).unwrap(), stream.dict.get(key).unwrap());
                }
            }
        }
        for (number, page) in doc.get_pages() {
            let before = original
                .get_dictionary(original.get_pages()[&number])
                .unwrap();
            let after = doc.get_dictionary(page).unwrap();
            for key in [b"MediaBox".as_slice(), b"Rotate"] {
                assert_eq!(after.get(key).unwrap(), before.get(key).unwrap());
            }
            let text = doc.extract_text(&[number]).unwrap();
            assert_eq!(text.matches("Record QA-").count(), 1, "{text}");
            // Match the current native body output: sparse segmentation already
            // omits this line's final period at the PDF's embedded scan DPI.
            let ending = if psm == 3 { "." } else { "" };
            assert!(
                text.contains(&format!(
                    "Synthetic packet; preserve every page and original scan{ending} \n"
                )),
                "PSM {psm}: {text}"
            );
            let rotation = before.get(b"Rotate").unwrap().as_i64().unwrap();
            let mut inside = false;
            let mut content = Content::decode(&doc.get_page_content(page).unwrap()).unwrap();
            content.operations.retain(|op| {
                if op.operator == "Tm" {
                    let x = op.operands[4].as_float().unwrap();
                    let y = op.operands[5].as_float().unwrap();
                    let (x, y) = if rotation == 180 {
                        (500. - x, 650. - y)
                    } else {
                        (x, y)
                    };
                    inside = (220. ..250.).contains(&x) && (300. ..355.).contains(&y);
                }
                !matches!(op.operator.as_str(), "Tj" | "TJ") || inside
            });
            let contents = doc.add_object(lopdf::Stream::new(
                lopdf::dictionary! {},
                content.encode().unwrap(),
            ));
            doc.get_dictionary_mut(page)
                .unwrap()
                .set("Contents", Object::Reference(contents));
            assert_eq!(
                doc.extract_text(&[number]).unwrap().trim(),
                number.to_string(),
                "PSM {psm}, page {number}"
            );
        }
    }
}
