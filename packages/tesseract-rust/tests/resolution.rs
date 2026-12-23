use poe_tesseract::{Options, recognize, recognize_images};
use std::io::Cursor;
use tiff::encoder::{Rational, TiffEncoder, colortype::RGB8};
use tiff::tags::ResolutionUnit;

fn png(dpi: Option<u32>) -> Vec<u8> {
    let image = image::load_from_memory(include_bytes!("fixtures/english.png"))
        .unwrap()
        .into_rgb8();
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, image.width(), image.height());
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_pixel_dims(dpi.map(|dpi| png::PixelDimensions {
            xppu: (f64::from(dpi) / 0.0254).round() as u32,
            yppu: (f64::from(dpi) / 0.0254).round() as u32,
            unit: png::Unit::Meter,
        }));
        encoder
            .write_header()
            .unwrap()
            .write_image_data(image.as_raw())
            .unwrap();
    }
    bytes
}

// Tesseract 5.5.2 baseapi.cpp::Threshold retains valid source DPI; without it
// the source resolution is 70 while page segmentation estimates its own DPI.
// hocrrenderer.cpp exposes that source value as scan_res on each page.
#[test]
fn absent_dpi_uses_metadata_or_native_estimation() {
    for (input, dpi) in [(png(None), 70), (png(Some(150)), 150)] {
        let result = recognize(&input, &Options::default()).unwrap();
        assert!(
            result.hocr.contains(&format!("scan_res {dpi} {dpi}")),
            "{}",
            result.hocr
        );
        assert_eq!(result.text, "HELLO WORLD 12345\n");
    }
}

#[test]
fn explicit_dpi_overrides_image_metadata() {
    let result = recognize(
        &png(Some(150)),
        &Options {
            dpi: Some(300),
            ..Options::default()
        },
    )
    .unwrap();
    assert!(result.hocr.contains("scan_res 300 300"));
    assert_eq!(result.text, "HELLO WORLD 12345\n");
}

#[test]
fn diagnostics_count_toward_the_output_budget_and_reset_after_failure() {
    let image = include_bytes!("fixtures/english.png");
    let result = recognize(image, &Options::default()).unwrap();
    assert_eq!(result.diagnostics, "Estimating resolution as 720\n");
    let total = result.text.len()
        + result.tsv.len()
        + result.hocr.len()
        + result.diagnostics.len()
        + result
            .artifacts
            .iter()
            .map(|item| item.data.len())
            .sum::<usize>();
    let mut options = Options::default();
    options.limits.max_output_bytes = total;
    assert!(recognize(image, &options).is_ok());
    options.limits.max_output_bytes -= 1;
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("output byte limit")
    );
    options.limits.max_output_bytes = 1;
    assert!(
        recognize(image, &options)
            .unwrap_err()
            .contains("output byte limit")
    );
    let result = recognize(
        image,
        &Options {
            dpi: Some(300),
            ..Options::default()
        },
    )
    .unwrap();
    assert_eq!(result.diagnostics, "");
    assert_eq!(result.text, "HELLO WORLD 12345\n");
}

#[test]
fn image_lists_reset_resolution_for_each_page() {
    let result = recognize_images(
        &[&png(Some(150)), &png(None), &png(Some(200))],
        &Options::default(),
    )
    .unwrap();
    let pages: Vec<_> = result
        .hocr
        .lines()
        .filter(|line| line.contains("scan_res"))
        .collect();
    for (page, dpi) in pages.iter().zip([150, 70, 200]) {
        assert!(page.contains(&format!("scan_res {dpi} {dpi}")), "{page}");
    }
    assert_eq!(pages.len(), 3);
    assert_eq!(result.diagnostics, "Estimating resolution as 720\n");
}

#[test]
fn jpeg_and_tiff_keep_image_resolution_including_later_directories() {
    let image = image::load_from_memory(include_bytes!("fixtures/english.png"))
        .unwrap()
        .into_rgb8();
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95);
    encoder.set_pixel_density(image::codecs::jpeg::PixelDensity::dpi(150));
    encoder.encode_image(&image).unwrap();
    let result = recognize(&jpeg, &Options::default()).unwrap();
    assert!(result.hocr.contains("scan_res 150 150"), "{}", result.hocr);
    let mut bytes = Cursor::new(Vec::new());
    {
        let mut encoder = TiffEncoder::new(&mut bytes).unwrap();
        for dpi in [150, 200] {
            let mut page = encoder
                .new_image::<RGB8>(image.width(), image.height())
                .unwrap();
            page.resolution(ResolutionUnit::Inch, Rational { n: dpi, d: 1 });
            page.write_data(image.as_raw()).unwrap();
        }
    }
    let result = recognize(bytes.get_ref(), &Options::default()).unwrap();
    let pages: Vec<_> = result
        .hocr
        .lines()
        .filter(|line| line.contains("scan_res"))
        .collect();
    assert!(pages[0].contains("scan_res 150 150"), "{}", pages[0]);
    assert!(pages[1].contains("scan_res 200 200"), "{}", pages[1]);
}

#[test]
fn bmp_resolution_uses_vertical_pixels_per_meter() {
    let image = image::load_from_memory(include_bytes!("fixtures/english.png")).unwrap();
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, image::ImageFormat::Bmp).unwrap();
    let bytes = bytes.get_mut();
    bytes[38..42].copy_from_slice(&11811_i32.to_le_bytes());
    bytes[42..46].copy_from_slice(&5906_i32.to_le_bytes());
    let result = recognize(bytes, &Options::default()).unwrap();
    assert!(result.hocr.contains("scan_res 150 150"), "{}", result.hocr);
    assert_eq!(result.text, "HELLO WORLD 12345\n");
}

#[cfg(feature = "pdf")]
#[test]
fn pdf_output_uses_the_recognized_page_resolution() {
    for (metadata, dpi, expected) in [
        (None, None, 70),
        (Some(150), None, 150),
        (Some(150), Some(300), 300),
    ] {
        let result = recognize(
            &png(metadata),
            &Options {
                dpi,
                config: &["tessedit_create_pdf 1".into()],
                ..Options::default()
            },
        )
        .unwrap();
        let pdf = result
            .artifacts
            .iter()
            .find(|item| item.extension == "pdf")
            .unwrap();
        let document = lopdf::Document::load_mem(&pdf.data).unwrap();
        let page = document.get_pages()[&1];
        let rect = document
            .get_dictionary(page)
            .unwrap()
            .get(b"MediaBox")
            .unwrap()
            .as_array()
            .unwrap();
        assert!((rect[2].as_float().unwrap() - 1200. * 72. / expected as f32).abs() < 0.01);
        assert!((rect[3].as_float().unwrap() - 220. * 72. / expected as f32).abs() < 0.01);
    }
}
