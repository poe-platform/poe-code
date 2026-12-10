use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;
fn render(source: &str) -> terminal_png_rust::image::DecodedImage {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("rsvg-convert -f png /in.svg -o /out.png")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        16 * 1024 * 1024,
    )
    .unwrap()
}
fn fixtures() -> [(&'static str, &'static [u8]); 6] {
    macro_rules! fixture {
        ($name:literal) => {
            (
                include_str!(concat!("fixtures/resvg-blur/", $name, ".svg")),
                include_bytes!(concat!("fixtures/resvg-blur/", $name, ".png")).as_slice(),
            )
        };
    }
    [
        fixture!("simple-case"),
        fixture!("stdDeviation-with-two-different-values"),
        fixture!("stdDeviation=0-5"),
        fixture!("stdDeviation=5-0"),
        fixture!("small-stdDeviation"),
        fixture!("complex-transform"),
    ]
}
#[test]
fn original_resvg_gaussian_blur_cases_match_reference_pixels() {
    for (source, png) in fixtures() {
        let expected = terminal_png_rust::png::decode(png, 16 * 1024 * 1024).unwrap();
        let source = source.replacen(
            "<svg ",
            &format!(
                "<svg width=\"{}\" height=\"{}\" ",
                expected.width, expected.height
            ),
            1,
        );
        let actual = render(&source);
        assert_eq!(
            (actual.width, actual.height),
            (expected.width, expected.height)
        );
        let mut sum = 0usize;
        let mut large = 0;
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            for c in 0..3 {
                let white = |p: &[u8; 4]| {
                    (u32::from(p[c]) * u32::from(p[3]) + 255 * (255 - u32::from(p[3])) + 127) / 255
                };
                let error = white(a).abs_diff(white(b)) as usize;
                sum += error;
                large += usize::from(error > 15);
            }
        }
        let mean = sum as f64 / (actual.pixels.len() * 3) as f64;
        assert!(mean < 2., "mean {mean}, {source}");
        assert!(
            large < actual.pixels.len() / 40,
            "large errors {large}, {source}"
        );
    }
}
#[test]
fn chart_glow_colors_blurred_source_alpha_and_keeps_other_text_searchable() {
    let source = r##"<svg width="160" height="100"><defs><filter id="g" filterUnits="userSpaceOnUse" x="0" y="0" width="160" height="100" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="5" result="blur"/><feFlood flood-color="#208040" flood-opacity=".5"/><feComposite in2="blur" operator="in"/></filter></defs><g filter="url(#g)" opacity=".5"><rect x="40" y="20" width="80" height="60" fill="red" fill-opacity=".5"/></g><text x="5" y="98">Forecast</text></svg>"##;
    let image = render(source);
    let center = image.pixels[50 * 160 + 80];
    assert!(
        center[..3]
            .iter()
            .zip([32, 128, 64])
            .all(|(&a, b)| a.abs_diff(b) <= 2),
        "{center:?}"
    );
    assert!(center[3].abs_diff(32) <= 1, "{center:?}");
    let edge = image.pixels[50 * 160 + 40][3];
    let outside = image.pixels[50 * 160 + 35][3];
    assert!((14..=19).contains(&edge), "{edge}");
    assert!((3..=8).contains(&outside), "{outside}");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf /in.svg -o /out.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let text = shell.exec("pdftotext /out.pdf -").unwrap();
    assert!(text.stdout.contains("Forecast"), "{}", text.stdout);
}
#[test]
fn invalid_or_unbounded_filters_preserve_existing_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for sigma in ["NaN", "inf", "1e999", "1 2 3", "-1"] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="100" height="80"><filter id="f"><feGaussianBlur stdDeviation="{sigma}"/></filter><rect width="50" height="50" filter="url(#f)"/></svg>"#).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("rsvg-convert -f pdf /in.svg -o /out.pdf")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{sigma}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    let source = r#"<svg width="100" height="80"><filter id="f" filterUnits="userSpaceOnUse" width="1000000" height="1000000"><feGaussianBlur stdDeviation="4"/></filter><rect width="50" height="50" filter="url(#f)"/></svg>"#;
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(source.into())], 64 * 1024).is_err());
}

#[test]
fn blur_interpolates_premultiplied_channels_in_the_selected_color_space() {
    let source = r#"<svg width="100" height="60"><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="60" color-interpolation-filters="SPACE"><feGaussianBlur stdDeviation="5"/></filter><g filter="url(#f)"><rect width="50" height="60" fill="red"/><rect x="50" width="50" height="60" fill="blue"/></g></svg>"#;
    let linear = render(&source.replace("SPACE", "linearRGB"));
    let srgb = render(&source.replace("SPACE", "sRGB"));
    let styled = source
        .replace("<svg ", "<svg style=\"color-interpolation-filters:sRGB\" ")
        .replace(" color-interpolation-filters=\"SPACE\"", "");
    assert!(
        render(&styled).pixels == srgb.pixels,
        "Inherited CSS filter color space differs from the filter attribute"
    );

    let a = linear.pixels[30 * 100 + 50];
    let b = srgb.pixels[30 * 100 + 50];
    assert!(
        (175..=195).contains(&a[0]) && (175..=200).contains(&a[2]),
        "{a:?}"
    );
    assert!(
        (115..=135).contains(&b[0]) && (120..=145).contains(&b[2]),
        "{b:?}"
    );
    assert_eq!(a[3], 255);
    assert_eq!(b[3], 255);
    // The image boundary uses transparent samples, not a duplicated edge pixel.
    assert!((120..=145).contains(&srgb.pixels[30 * 100][3]));
}
#[test]
fn clip_mask_and_opacity_apply_after_filtering_and_references_keep_coordinates() {
    let source = r##"<svg width="140" height="80"><defs><filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><feGaussianBlur stdDeviation="4"/></filter><clipPath id="c"><rect width="50" height="80"/></clipPath><rect id="r" x="20" y="10" width="60" height="60" fill="blue"/></defs><g transform="translate(20 0)" opacity=".5"><g filter="url(#f)" clip-path="url(#c)"><use href="#r"/></g></g></svg>"##;
    let image = render(source);
    assert!(image.pixels[40 * 140 + 69][3].abs_diff(128) <= 1);
    assert_eq!(image.pixels[40 * 140 + 72][3], 0);
    // At x=18.5, the boundary x=20 is 0.375 sigma away: CDF(-.375)*128.
    assert!(
        (43..=48).contains(&image.pixels[40 * 140 + 38][3]),
        "{}",
        image.pixels[40 * 140 + 38][3]
    );
    let masked=source.replace("</defs>",r#"<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><rect width="100" height="80" fill="white" opacity=".5"/></mask></defs>"#)
        .replace(r#"filter="url(#f)" clip-path="url(#c)""#,r#"filter="url(#f)" clip-path="url(#c)" mask="url(#m)""#);
    let image = render(&masked);
    assert!(image.pixels[40 * 140 + 60][3].abs_diff(64) <= 1);
    let nested = source.replace(
        r##"<use href="#r"/>"##,
        r##"<use href="#r" filter="url(#f)"/>"##,
    );
    let image = render(&nested);
    assert!(image.pixels[40 * 140 + 60][3] > 120);
}
#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_matches_original_resvg_blur_fixtures() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    for (source, png) in fixtures() {
        let expected = terminal_png_rust::png::decode(png, 16 * 1024 * 1024).unwrap();
        let source = source.replacen(
            "<svg ",
            &format!(
                "<svg width=\"{}\" height=\"{}\" ",
                expected.width, expected.height
            ),
            1,
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("rsvg-convert -f pdf /in.svg -o /out.pdf")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let pdf =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
        let mut child=Command::new("python3").args(["-c",r#"
import io,sys,pypdfium2 as pdfium
from PIL import Image,ImageChops,ImageStat
length=int(sys.stdin.buffer.readline());pdf=pdfium.PdfDocument(sys.stdin.buffer.read(length))
a=pdf[0].render(scale=4/3).to_pil().convert('RGB');p=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA')
e=Image.new('RGBA',p.size,'white');e.alpha_composite(p);e=e.convert('RGB');assert a.size==e.size
mean=ImageStat.Stat(ImageChops.difference(a,e)).mean
assert max(mean)<3,mean
"#]).stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let input = child.stdin.as_mut().unwrap();
        writeln!(input, "{}", pdf.len()).unwrap();
        input.write_all(&pdf).unwrap();
        input.write_all(png).unwrap();
        let result = child.wait_with_output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}
