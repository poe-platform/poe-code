#![cfg(feature = "pdf")]
use lopdf::{Document, Object, Stream, dictionary};
use poe_tesseract::{
    Options,
    pdf::{PdfOptions, recognize_pdf},
};

fn document(image: Stream) -> (Vec<u8>, lopdf::ObjectId) {
    let mut doc = Document::with_version("1.7");
    let pages = doc.new_object_id();
    let image_id = doc.add_object(image);
    let content = doc.add_object(Stream::new(
        dictionary! {},
        b"q 64 0 0 64 0 0 cm /Scan Do Q".to_vec(),
    ));
    let page = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages, "MediaBox" => vec![0.into(), 0.into(), 64.into(), 64.into()], "Resources" => dictionary! { "XObject" => dictionary! { "Scan" => image_id } }, "Contents" => content });
    doc.objects.insert(
        pages,
        dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![Object::Reference(page)] }
            .into(),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    doc.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    (bytes, image_id)
}

fn optimized(input: &[u8], image_id: lopdf::ObjectId, level: u8) -> Stream {
    let result = recognize_pdf(
        input,
        &Options::default(),
        &PdfOptions {
            // Exclude this page from recognition so the test isolates optimization.
            pages: Some("2".into()),
            output_type: "pdf".into(),
            optimize: level,
            ..Default::default()
        },
    )
    .unwrap();
    let doc = Document::load_mem(&result.pdf).unwrap();
    doc.get_object(image_id)
        .unwrap()
        .as_stream()
        .unwrap()
        .clone()
}

#[test]
fn recompresses_grayscale_and_rgb_jpegs() {
    for channels in [1, 3] {
        let pixels: Vec<u8> = (0..64 * 64 * channels)
            .map(|i| ((i * 17 + i / 64) % 256) as u8)
            .collect();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100)
            .encode(
                &pixels,
                64,
                64,
                if channels == 1 {
                    image::ExtendedColorType::L8
                } else {
                    image::ExtendedColorType::Rgb8
                },
            )
            .unwrap();
        let (input, id) = document(Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 64, "Height" => 64, "BitsPerComponent" => 8, "ColorSpace" => if channels == 1 { "DeviceGray" } else { "DeviceRGB" }, "Filter" => "DCTDecode" },
            jpeg.clone(),
        ));
        let result = optimized(&input, id, 3);
        assert!(
            result.content.len() < jpeg.len(),
            "{channels}-channel JPEG was not optimized"
        );
        assert_eq!(
            image::load_from_memory(&result.content).unwrap().width(),
            64
        );
        assert_eq!(optimized(&input, id, 0).content, jpeg);
    }
}

#[test]
fn accepts_upstream_image_quality_controls() {
    let args = [
        "--jpeg-quality=55",
        "--png-quality",
        "80",
        "in.pdf",
        "out.pdf",
    ]
    .map(String::from);
    assert!(poe_tesseract::cli::parse_ocrmypdf(&args).is_ok());
}

fn png_stream(
    pixels: &[u8],
    color: png::ColorType,
    bits: png::BitDepth,
    palette: Option<&[u8]>,
) -> Stream {
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, 64, 64);
        encoder.set_color(color);
        encoder.set_depth(bits);
        encoder.set_compression(png::Compression::NoCompression);
        encoder.set_filter(png::Filter::Paeth);
        if let Some(palette) = palette {
            encoder.set_palette(palette);
        }
        encoder
            .write_header()
            .unwrap()
            .write_image_data(pixels)
            .unwrap();
    }
    let mut compressed = Vec::new();
    let mut at = 8;
    while at < png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        if &png[at + 4..at + 8] == b"IDAT" {
            compressed.extend_from_slice(&png[at + 8..at + 8 + len]);
        }
        at += len + 12;
    }
    let colorspace: Object = if let Some(palette) = palette {
        vec![
            "Indexed".into(),
            "DeviceRGB".into(),
            ((palette.len() / 3 - 1) as i64).into(),
            Object::string_literal(palette),
        ]
        .into()
    } else if color == png::ColorType::Grayscale {
        "DeviceGray".into()
    } else {
        "DeviceRGB".into()
    };
    Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 64, "Height" => 64, "ColorSpace" => colorspace, "BitsPerComponent" => bits as i64, "Filter" => "FlateDecode", "DecodeParms" => dictionary! { "Predictor" => 15, "Colors" => color.samples() as i64, "Columns" => 64, "BitsPerComponent" => bits as i64 } },
        compressed,
    )
}

#[test]
fn losslessly_recompresses_flate_grayscale_rgb_and_indexed_images() {
    for (color, bits, palette, pixels) in [
        (
            png::ColorType::Grayscale,
            png::BitDepth::Eight,
            None,
            vec![120; 64 * 64],
        ),
        (
            png::ColorType::Rgb,
            png::BitDepth::Eight,
            None,
            vec![120; 64 * 64 * 3],
        ),
        (
            png::ColorType::Indexed,
            png::BitDepth::One,
            Some(&[0, 0, 0, 255, 255, 255][..]),
            vec![0x55; 8 * 64],
        ),
    ] {
        let stream = png_stream(&pixels, color, bits, palette);
        let before = stream.content.len();
        let colorspace = stream.dict.get(b"ColorSpace").unwrap().clone();
        let (input, id) = document(stream);
        let result = optimized(&input, id, 1);
        assert!(
            result.content.len() < before,
            "{color:?} Flate image was not recompressed"
        );
        assert_eq!(result.dict.get(b"ColorSpace").unwrap(), &colorspace);
        // The optimizer normalizes predictors to plain Flate data.
        assert_eq!(result.decompressed_content().unwrap(), pixels);
    }
}

fn with_options(input: &[u8], id: lopdf::ObjectId, options: PdfOptions) -> Stream {
    let result = recognize_pdf(
        input,
        &Options::default(),
        &PdfOptions {
            pages: Some("2".into()),
            output_type: "pdf".into(),
            ..options
        },
    )
    .unwrap();
    Document::load_mem(&result.pdf)
        .unwrap()
        .get_object(id)
        .unwrap()
        .as_stream()
        .unwrap()
        .clone()
}

#[test]
fn quality_controls_change_jpeg_and_flate_output_without_loss_at_level_one() {
    let mut state = 0x12345678_u32;
    let pixels: Vec<u8> = (0..64 * 64)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        })
        .collect();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100)
        .encode(&pixels, 64, 64, image::ExtendedColorType::L8)
        .unwrap();
    let stream = Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 64, "Height" => 64, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
        jpeg,
    );
    let (input, id) = document(stream);
    let low = with_options(
        &input,
        id,
        PdfOptions {
            optimize: 2,
            jpeg_quality: 20,
            ..Default::default()
        },
    );
    let high = with_options(
        &input,
        id,
        PdfOptions {
            optimize: 2,
            jpeg_quality: 90,
            ..Default::default()
        },
    );
    assert!(low.content.len() < high.content.len());

    let (input, id) = document(png_stream(
        &pixels,
        png::ColorType::Grayscale,
        png::BitDepth::Eight,
        None,
    ));
    let exact = with_options(
        &input,
        id,
        PdfOptions {
            optimize: 3,
            png_quality: 100,
            ..Default::default()
        },
    );
    assert_eq!(exact.decompressed_content().unwrap(), pixels);
    let low = with_options(
        &input,
        id,
        PdfOptions {
            optimize: 3,
            png_quality: 10,
            ..Default::default()
        },
    );
    assert_eq!(
        low.dict.get(b"ColorSpace").unwrap().as_array().unwrap()[1]
            .as_name()
            .unwrap(),
        b"DeviceGray"
    );
    let palette = low.dict.get(b"ColorSpace").unwrap().as_array().unwrap()[3]
        .as_str()
        .unwrap();
    let indices = low.decompressed_content().unwrap();
    assert!(low.content.len() + palette.len() < exact.content.len());
    assert!(
        indices
            .iter()
            .zip(&pixels)
            .all(|(&index, &pixel)| palette[index as usize].abs_diff(pixel) < 16)
    );
    let lossless = with_options(
        &input,
        id,
        PdfOptions {
            optimize: 1,
            png_quality: 10,
            ..Default::default()
        },
    );
    assert_eq!(lossless.decompressed_content().unwrap(), pixels);
}

#[test]
fn masks_keep_their_pixels_and_color_key_samples() {
    let pixels: Vec<u8> = (0..64 * 64 * 3)
        .map(|i| ((i * 71 + i / 64 * 31) % 256) as u8)
        .collect();
    for matte in [false, true] {
        let (input, id) = document(png_stream(
            &pixels,
            png::ColorType::Rgb,
            png::BitDepth::Eight,
            None,
        ));
        let mut doc = Document::load_mem(&input).unwrap();
        let mut mask = png_stream(
            &vec![120; 64 * 64],
            png::ColorType::Grayscale,
            png::BitDepth::Eight,
            None,
        );
        if matte {
            mask.dict.set("Matte", vec![0.into(), 0.into(), 0.into()]);
        }
        let mask_id = doc.add_object(mask);
        doc.get_object_mut(id)
            .unwrap()
            .as_stream_mut()
            .unwrap()
            .dict
            .set("SMask", mask_id);
        let original = doc
            .get_object(id)
            .unwrap()
            .as_stream()
            .unwrap()
            .content
            .clone();
        let mut input = Vec::new();
        doc.save_to(&mut input).unwrap();
        let result = recognize_pdf(
            &input,
            &Options::default(),
            &PdfOptions {
                pages: Some("2".into()),
                output_type: "pdf".into(),
                optimize: 3,
                ..Default::default()
            },
        )
        .unwrap();
        let output = Document::load_mem(&result.pdf).unwrap();
        let image = output.get_object(id).unwrap().as_stream().unwrap();
        assert_eq!(
            image.dict.get(b"SMask").unwrap().as_reference().unwrap(),
            mask_id
        );
        assert_eq!(
            output
                .get_object(mask_id)
                .unwrap()
                .as_stream()
                .unwrap()
                .decompressed_content()
                .unwrap(),
            vec![120; 64 * 64]
        );
        if matte {
            assert_eq!(image.content, original);
        } else {
            assert!(image.content.len() < original.len());
        }
    }
    let mut stream = png_stream(&pixels, png::ColorType::Rgb, png::BitDepth::Eight, None);
    let mask: Object = vec![0.into(), 0.into(), 0.into(), 0.into(), 0.into(), 0.into()].into();
    stream.dict.set("Mask", mask.clone());
    let (input, id) = document(stream);
    let output = optimized(&input, id, 3);
    assert_eq!(output.decompressed_content().unwrap(), pixels);
    assert_eq!(output.dict.get(b"Mask").unwrap(), &mask);
}

#[test]
fn preserves_custom_decode_and_bounds_inflate_and_pixels() {
    let pixels = vec![120; 64 * 64];
    for mode in ["decode", "inflate", "pixels"] {
        let mut stream = png_stream(
            &pixels,
            png::ColorType::Grayscale,
            png::BitDepth::Eight,
            None,
        );
        match mode {
            "decode" => {
                stream.dict.set("Decode", vec![1.into(), 0.into()]);
            }
            "inflate" => {
                stream.dict.set("Height", 1);
            }
            _ => {
                stream.dict.set("Width", 100_000);
                stream.dict.set("Height", 100_000);
            }
        }
        let content = stream.content.clone();
        let (input, id) = document(stream);
        assert_eq!(optimized(&input, id, 3).content, content, "{mode}");
    }
}

#[test]
fn validates_quality_and_optional_jbig2_before_reading_input() {
    use poe_tesseract::cli::{PdfAction, parse_ocrmypdf};
    for flag in [
        "--jpeg-quality=101",
        "--jpg-quality=-1",
        "--png-quality=1.5",
        "--jbig2-threshold=NaN",
        "--jbig2-threshold=0.3",
        "--jbig2-page-group-size=0",
        "--jbig2-page-group-size=10001",
    ] {
        let error = parse_ocrmypdf(&[flag.into(), "in.pdf".into(), "out.pdf".into()]).unwrap_err();
        assert!(!format!("{error:?}").contains("Unsupported"), "{error:?}");
    }
    let request = parse_ocrmypdf(&[
        "--optimize=0".into(),
        "--jbig2-lossy".into(),
        "--jbig2-page-group-size=10".into(),
        "--jbig2-threshold=0.8".into(),
        "--jpg-quality=90".into(),
        "in.pdf".into(),
        "out.pdf".into(),
    ])
    .unwrap();
    let PdfAction::Recognize(request) = request else {
        panic!("expected request")
    };
    assert_eq!(request.jpeg_quality, 90);
    assert!(request.jbig2_lossy);
    assert_eq!(request.jbig2_page_group_size, 10);
    assert_eq!(request.jbig2_threshold, 0.8);
    let error = recognize_pdf(
        b"unread input",
        &Options::default(),
        &PdfOptions {
            jbig2_lossy: true,
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("JBIG2 encoding is unavailable"), "{error}");
}
