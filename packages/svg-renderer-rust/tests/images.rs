use svg_renderer_rust::{
    pdf, png,
    raster::{Image, Options, render},
};
fn base64(bytes: &[u8]) -> String {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            out.push(if i > chunk.len() {
                '='
            } else {
                alphabet[((n >> shift) & 63) as usize] as char
            });
        }
    }
    out
}
#[test]
fn embedded_png_keeps_pixels_alpha_transform_and_pdf_image_object() {
    let bytes = png::encode(
        &Image {
            width: 2,
            height: 1,
            rgba: vec![255, 0, 0, 255, 0, 0, 255, 128],
        },
        10000,
        None,
    )
    .unwrap();
    let svg = format!(
        "<svg width='8' height='4'><g transform='translate(2,1)'><image width='4' height='2' href='data:image/png;base64,{}'/></g></svg>",
        base64(&bytes)
    );
    let image = render(&svg, Options::default()).unwrap();
    assert_eq!(&image.rgba[(8 + 2) * 4..(8 + 3) * 4], &[255, 0, 0, 255]);
    assert_eq!(&image.rgba[(8 + 5) * 4..(8 + 6) * 4], &[0, 0, 255, 128]);
    assert_eq!(&image.rgba[..4], &[0, 0, 0, 0]);
    let pdf = pdf::render(&svg, Options::default(), 100_000).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.contains("/Subtype /Image /Width 2 /Height 1"));
    assert!(text.contains("/SMask"));
    assert!(pdf::render(&svg, Options::default(), 100).is_err());
    assert!(
        render(
            &svg,
            Options {
                max_operations: 10,
                ..Options::default()
            }
        )
        .is_err()
    );
}
#[test]
fn external_and_corrupt_images_fail_without_output() {
    for href in [
        "file:///secret.png",
        "https://example.com/i.png",
        "data:image/png;base64,AAAA",
    ] {
        let svg =
            format!("<svg width='8' height='4'><image width='4' height='2' href='{href}'/></svg>");
        assert!(render(&svg, Options::default()).is_err());
        assert!(pdf::render(&svg, Options::default(), 100_000).is_err());
    }
}

#[test]
fn empty_image_href_paints_nothing_with_authored_dimensions() {
    // Vega 6.5 image-load rejection in Chrome emits an empty href while
    // retaining authored dimensions. It contributes no painted pixels.
    let background = "<rect width='8' height='4' fill='red'/>";
    let foreground = "<rect x='6' width='2' height='4' fill='blue'/>";
    let expected = render(
        &format!("<svg width='8' height='4'>{background}{foreground}</svg>"),
        Options::default(),
    )
    .unwrap();
    for attribute in ["href", "xlink:href"] {
        let svg = format!(
            "<svg width='8' height='4'>{background}<image x='1' y='1' width='6' height='2' {attribute}=''/>{foreground}</svg>"
        );
        assert_eq!(
            render(&svg, Options::default()).unwrap().rgba,
            expected.rgba
        );
        let bytes = pdf::render(&svg, Options::default(), 100_000).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("/Subtype /Image"));
        assert!(pdf::render(&svg, Options::default(), 1).is_err());
        let limits = Options {
            max_operations: 0,
            ..Options::default()
        };
        assert!(render(&svg, limits).is_err());
        let limits = Options {
            max_operations: 0,
            ..Options::default()
        };
        assert!(pdf::render(&svg, limits, 100_000).is_err());
    }
}

#[test]
fn image_sampling_interpolates_premultiplied_alpha_and_preserves_aspect() {
    let bytes = png::encode(
        &Image {
            width: 2,
            height: 1,
            rgba: vec![255, 0, 0, 255, 0, 0, 255, 0],
        },
        10000,
        None,
    )
    .unwrap();
    let svg = format!(
        "<svg width='8' height='8'><image width='8' height='8' href='data:image/png;base64,{}'/></svg>",
        base64(&bytes)
    );
    let image = render(&svg, Options::default()).unwrap();
    assert_eq!(&image.rgba[..4], &[0, 0, 0, 0]);
    let pixel = &image.rgba[(8 * 3 + 3) * 4..(8 * 3 + 4) * 4];
    assert_eq!(pixel, &[255, 0, 0, 159]);
}

#[test]
fn image_header_dimensions_share_codecs_and_debit_the_callers_budget() {
    let bytes = png::encode(
        &Image {
            width: 2,
            height: 3,
            rgba: vec![255; 24],
        },
        10000,
        None,
    )
    .unwrap();
    let uri = format!("data:image/png;base64,{}", base64(&bytes));
    let mut remaining = 1000;
    assert_eq!(
        svg_renderer_rust::image_dimensions(&uri, &mut remaining).unwrap(),
        [2., 3.]
    );
    assert!(remaining < 1000);
    assert!(svg_renderer_rust::image_dimensions(&uri, &mut 1).is_err());
}
