use super::*;
use image::{DynamicImage, GrayImage, ImageBuffer, Luma, LumaA, Rgb, Rgba};

unsafe extern "C" {
    fn pixGetDepth(pix: *const c_void) -> i32;
    fn pixGetPixel(pix: *const c_void, x: i32, y: i32, value: *mut u32) -> i32;
}

#[test]
fn grayscale_and_rgb_match_across_thresholding_methods() {
    let gray = image::load_from_memory(include_bytes!("../tests/fixtures/english.png"))
        .unwrap()
        .into_luma8();
    let gray = DynamicImage::ImageLuma8(gray);
    let rgb = DynamicImage::ImageRgb8(gray.to_rgb8());
    for method in ["0", "1", "2"] {
        let results: Vec<_> = [&gray, &rgb]
            .into_iter()
            .map(|image| {
                let mut encoded = Cursor::new(Vec::new());
                image.write_to(&mut encoded, ImageFormat::Png).unwrap();
                let (engine, ..) = prepare(encoded.get_ref(), &Options::default()).unwrap();
                engine.set_variable("thresholding_method", method).unwrap();
                engine.recognize().unwrap();
                (
                    engine.get_utf8_text().unwrap(),
                    engine.mean_text_conf().unwrap(),
                    engine.get_tsv_text(0).unwrap(),
                    engine.get_hocr_text(0).unwrap(),
                )
            })
            .collect();
        assert!(results[0].0.contains("HELLO WORLD"));
        assert_eq!(results[0], results[1], "thresholding method {method}");
    }
}

#[test]
fn grayscale_stays_eight_bit_with_unaligned_rows() {
    for width in [1, 3, 4, 5, 17] {
        let gray = GrayImage::from_fn(width, 3, |x, y| Luma([(x * 7 + y * 19) as u8]));
        let mut encoded = Cursor::new(Vec::new());
        gray.write_to(&mut encoded, ImageFormat::Png).unwrap();
        let (engine, actual_width, height, _) =
            prepare(encoded.get_ref(), &Options::default()).unwrap();
        assert_eq!((actual_width, height), (width, 3));
        let input = engine.get_input_image().unwrap();
        // The engine owns this Pix and remains alive for every read.
        unsafe {
            assert_eq!(pixGetDepth(input), 8);
            for (x, y, pixel) in gray.enumerate_pixels() {
                let mut value = 0;
                assert_eq!(pixGetPixel(input, x as i32, y as i32, &mut value), 0);
                assert_eq!(value, u32::from(pixel[0]));
            }
        }
    }
}

#[test]
fn other_formats_keep_rgb_and_white_alpha_compositing() {
    for (image, expected) in [
        (
            DynamicImage::ImageRgb8(ImageBuffer::from_pixel(5, 3, Rgb([20, 40, 60]))),
            [20, 40, 60],
        ),
        (
            DynamicImage::ImageRgba8(ImageBuffer::from_pixel(5, 3, Rgba([20, 40, 60, 128]))),
            [137, 147, 157],
        ),
        (
            DynamicImage::ImageLumaA8(ImageBuffer::from_pixel(5, 3, LumaA([20, 0]))),
            [255, 255, 255],
        ),
        (
            DynamicImage::ImageLuma16(ImageBuffer::from_pixel(5, 3, Luma([0x8080]))),
            [128, 128, 128],
        ),
    ] {
        let mut encoded = Cursor::new(Vec::new());
        image.write_to(&mut encoded, ImageFormat::Png).unwrap();
        let (engine, ..) = prepare(encoded.get_ref(), &Options::default()).unwrap();
        let input = engine.get_input_image().unwrap();
        // The engine owns this Pix and remains alive for every read.
        unsafe {
            assert_eq!(pixGetDepth(input), 32);
            let mut value = 0;
            assert_eq!(pixGetPixel(input, 4, 2, &mut value), 0);
            assert_eq!(value.to_be_bytes()[..3], expected);
        }
    }
}

#[test]
fn alpha_compositing_reuses_storage_and_preserves_every_alpha_value() {
    for width in [1, 3, 4, 5, 17] {
        let rgba = image::RgbaImage::from_fn(width, 256, |x, y| {
            Rgba([(x * 13 + y) as u8, (255 - y) as u8, 73, y as u8])
        });
        let allocation = rgba.as_ptr();
        let expected: Vec<_> = rgba
            .pixels()
            .flat_map(|pixel| {
                [pixel[0], pixel[1], pixel[2]].map(|channel| {
                    let opacity = f64::from(pixel[3]) / 255.0;
                    (f64::from(channel) * opacity + 255.0 * (1.0 - opacity)).round() as u8
                })
            })
            .collect();
        let rgb = rgb_on_white(rgba);
        assert_eq!(rgb, expected);
        assert_eq!(
            rgb.as_ptr(),
            allocation,
            "must not allocate another full-page buffer"
        );
    }
}
