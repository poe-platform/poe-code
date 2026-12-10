use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn convert(source: &str, format: &str) -> Vec<u8> {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec(&format!("rsvg-convert -f {format} /in.svg -o /out"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap()
}

fn fixtures() -> Vec<(&'static str, &'static str, &'static [u8])> {
    vec![
        ("paint-servers-linearGradient-default-attributes", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-default-attributes.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-default-attributes.png").as_slice()),
        ("paint-servers-linearGradient-many-stops", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-many-stops.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-many-stops.png").as_slice()),
        ("paint-servers-linearGradient-gradientUnits=userSpaceOnUse-with-percent", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientUnits=userSpaceOnUse-with-percent.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientUnits=userSpaceOnUse-with-percent.png").as_slice()),
        ("paint-servers-linearGradient-gradientUnits=objectBoundingBox-with-percent", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientUnits=objectBoundingBox-with-percent.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientUnits=objectBoundingBox-with-percent.png").as_slice()),
        ("paint-servers-linearGradient-gradientTransform-and-transform", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientTransform-and-transform.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientTransform-and-transform.png").as_slice()),
        ("paint-servers-linearGradient-gradientTransform-via-href", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientTransform-via-href.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-gradientTransform-via-href.png").as_slice()),
        ("paint-servers-linearGradient-attributes-via-xlink-href-complex-order", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-attributes-via-xlink-href-complex-order.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-attributes-via-xlink-href-complex-order.png").as_slice()),
        ("paint-servers-linearGradient-href-precedence-over-xlink", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-href-precedence-over-xlink.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-href-precedence-over-xlink.png").as_slice()),
        ("paint-servers-linearGradient-single-stop-with-opacity-used-by-fill-and-stroke", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-single-stop-with-opacity-used-by-fill-and-stroke.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-single-stop-with-opacity-used-by-fill-and-stroke.png").as_slice()),
        ("paint-servers-linearGradient-no-stops", include_str!("fixtures/resvg-gradients/paint-servers-linearGradient-no-stops.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-linearGradient-no-stops.png").as_slice()),
        ("paint-servers-stop-opacity-simple-case", include_str!("fixtures/resvg-gradients/paint-servers-stop-opacity-simple-case.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-stop-opacity-simple-case.png").as_slice()),
        ("paint-servers-stop-stops-with-equal-offset-3", include_str!("fixtures/resvg-gradients/paint-servers-stop-stops-with-equal-offset-3.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-stop-stops-with-equal-offset-3.png").as_slice()),
        ("paint-servers-stop-stop-with-smaller-offset", include_str!("fixtures/resvg-gradients/paint-servers-stop-stop-with-smaller-offset.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-stop-stop-with-smaller-offset.png").as_slice()),
        ("paint-servers-stop-stop-color-with-currentColor-2", include_str!("fixtures/resvg-gradients/paint-servers-stop-stop-color-with-currentColor-2.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-stop-stop-color-with-currentColor-2.png").as_slice()),
        ("paint-servers-radialGradient-default-attributes", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-default-attributes.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-default-attributes.png").as_slice()),
        ("paint-servers-radialGradient-focal-point-correction", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-focal-point-correction.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-focal-point-correction.png").as_slice()),
        ("paint-servers-radialGradient-gradientUnits=userSpaceOnUse-with-percent", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-gradientUnits=userSpaceOnUse-with-percent.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-gradientUnits=userSpaceOnUse-with-percent.png").as_slice()),
        ("paint-servers-radialGradient-gradientTransform-via-href", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-gradientTransform-via-href.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-gradientTransform-via-href.png").as_slice()),
        ("paint-servers-radialGradient-zero-r-with-stop-opacity-2", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-zero-r-with-stop-opacity-2.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-zero-r-with-stop-opacity-2.png").as_slice()),
        ("paint-servers-radialGradient-fr=0.2", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-fr=0.2.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-fr=0.2.png").as_slice()),
        ("paint-servers-radialGradient-fr=0.5", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-fr=0.5.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-fr=0.5.png").as_slice()),
        ("paint-servers-radialGradient-fr=0.7", include_str!("fixtures/resvg-gradients/paint-servers-radialGradient-fr=0.7.svg"), include_bytes!("fixtures/resvg-gradients/paint-servers-radialGradient-fr=0.7.png").as_slice()),
        ("painting-stroke-linear-gradient", include_str!("fixtures/resvg-gradients/painting-stroke-linear-gradient.svg"), include_bytes!("fixtures/resvg-gradients/painting-stroke-linear-gradient.png").as_slice()),
        ("painting-stroke-radial-gradient", include_str!("fixtures/resvg-gradients/painting-stroke-radial-gradient.svg"), include_bytes!("fixtures/resvg-gradients/painting-stroke-radial-gradient.png").as_slice()),
    ]
}

#[test]
fn original_resvg_gradient_fills_and_outlines() {
    for (name, source, png) in fixtures() {
        eprintln!("fixture: {name}");
        let expected = terminal_png_rust::png::decode(png, 16 * 1024 * 1024).unwrap();
        let source = source.replacen(
            "<svg ",
            &format!(
                "<svg width=\"{}\" height=\"{}\" ",
                expected.width, expected.height
            ),
            1,
        );
        let bytes = convert(&source, "png");
        let actual = terminal_png_rust::png::decode(&bytes, 16 * 1024 * 1024).unwrap();
        assert_eq!(
            (actual.width, actual.height),
            (expected.width, expected.height),
            "{name}"
        );
        let mut totals = [0usize; 4];
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            for k in 0..3 {
                totals[k] += (i32::from(a[k]) * i32::from(a[3]) / 255
                    - i32::from(b[k]) * i32::from(b[3]) / 255)
                    .unsigned_abs() as usize;
            }
            totals[3] += usize::from(a[3].abs_diff(b[3]));
        }
        let mean = totals.map(|v| v as f64 / actual.pixels.len() as f64);
        assert!(mean.iter().all(|&v| v < 2.), "{name}: {mean:?}");
    }
}

#[test]
fn gradient_masks_and_group_opacity_keep_alpha_and_later_paint() {
    for kind in ["alpha", "luminance"] {
        let source = format!(
            r##"<svg width="100" height="80"><defs><linearGradient id="g"><stop stop-color="red"/><stop offset="1" stop-color="blue" stop-opacity=".5"/></linearGradient><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80" style="mask-type:{kind}"><rect width="100" height="80" fill="url(#g)"/></mask></defs><g opacity=".5"><rect width="100" height="80" fill="green" mask="url(#m)"/></g><rect x="90" width="10" height="80" fill="red"/></svg>"##
        );
        let image =
            terminal_png_rust::png::decode(&convert(&source, "png"), 16 * 1024 * 1024).unwrap();
        let pixel = image.pixels[40 * 100 + 50];
        let expected = if kind == "alpha" { 95u8 } else { 13 };
        assert!(pixel[3].abs_diff(expected) <= 2, "{kind}: {pixel:?}");
        assert_eq!(image.pixels[40 * 100 + 95], [255, 0, 0, 255]);
    }
}

#[test]
fn repeating_gradients_cover_negative_coordinates() {
    for spread in ["repeat", "reflect"] {
        let source = format!(
            r##"<svg width="100" height="10"><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="20" x2="40" spreadMethod="{spread}"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="100" height="10" fill="url(#g)"/></svg>"##
        );
        let image =
            terminal_png_rust::png::decode(&convert(&source, "png"), 16 * 1024 * 1024).unwrap();
        for x in [5usize, 25, 45, 65, 85] {
            let cycle = ((x as f64 + 0.5 - 20.) / 20.).floor() as i32;
            let mut t = (x as f64 + 0.5).rem_euclid(20.) / 20.;
            if spread == "reflect" && cycle.rem_euclid(2) == 1 {
                t = 1. - t;
            }
            let pixel = image.pixels[5 * 100 + x];
            assert!(
                pixel[0].abs_diff(((1. - t) * 255.).round() as u8) <= 2,
                "{spread} {x}: {pixel:?}"
            );
            assert_eq!(pixel[3], 255);
        }
    }
}

#[test]
fn invalid_or_excessive_gradient_references_preserve_output() {
    let many_stops = format!(
        "<linearGradient id=\"g\">{}</linearGradient>",
        (0..1100)
            .map(|i| format!("<stop offset=\"{}\"/>", i as f64 / 1099.))
            .collect::<String>()
    );
    for definition in [
        many_stops.as_str(),
        r##"<linearGradient id="g" x2="0.000001" spreadMethod="repeat"><stop/><stop offset="1" stop-color="red"/></linearGradient>"##,
        r##"<linearGradient id="g" href="#g"/>"##,
        r##"<linearGradient id="g" href="https://example.invalid/gradient.svg#g"/>"##,
        r##"<linearGradient id="g" x2="NaN"><stop/><stop offset="1"/></linearGradient>"##,
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r##"<svg width="10" height="10">{definition}<rect width="10" height="10" fill="url(#g)"/></svg>"##).as_bytes(), &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"existing",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("rsvg-convert -f pdf /in.svg -o /out.pdf")
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"existing"
        );
    }
}

#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_matches_original_resvg_gradients() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let mut sources: Vec<_> = fixtures()
        .into_iter()
        .map(|(name, source, png)| (name.to_owned(), source.to_owned(), png.to_vec()))
        .collect();
    for style in [
        r#"stroke-linecap="round""#,
        r#"stroke-linecap="square""#,
        r#"stroke-linejoin="round""#,
        r#"stroke-linejoin="bevel""#,
        r#"stroke-dasharray="10 8" stroke-dashoffset="3" stroke-linecap="round""#,
    ] {
        let source = format!(
            r##"<svg width="100" height="100"><defs><linearGradient id="g"><stop stop-color="black"/><stop offset="1" stop-color="black"/></linearGradient></defs><rect width="100" height="100" fill="white"/><g stroke-width="16" {style}><path d="M20 70L50 20L80 70" fill="none" stroke="PAINT"/></g></svg>"##
        );
        let expected = convert(&source.replace("PAINT", "black"), "png");
        sources.push((
            style.to_owned(),
            source
                .replace("PAINT", "url(#g)")
                .replacen(r#"width="100" height="100""#, "", 1),
            expected,
        ));
    }
    for (name, source, png) in sources {
        let e = terminal_png_rust::png::decode(&png, 16 * 1024 * 1024).unwrap();
        let source = source.replacen(
            "<svg ",
            &format!("<svg width=\"{}\" height=\"{}\" ", e.width, e.height),
            1,
        );
        let pdf = convert(&source, "pdf");
        let mut child=Command::new("python3").args(["-c",r#"
import sys,io,pypdfium2 as pdfium
from PIL import Image,ImageChops,ImageStat
length=int(sys.stdin.buffer.readline());p=pdfium.PdfDocument(sys.stdin.buffer.read(length))
a=p[0].render(scale=4/3).to_pil().convert('RGB');e=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA')
b=Image.new('RGBA',e.size,'white');b.alpha_composite(e);b=b.convert('RGB')
assert a.size==b.size
mean=ImageStat.Stat(ImageChops.difference(a,b)).mean
assert max(mean)<float(sys.argv[1]),mean
"#]).arg(if name.starts_with("stroke-") { "1" } else { "3" }).stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let stdin = child.stdin.as_mut().unwrap();
        writeln!(stdin, "{}", pdf.len()).unwrap();
        stdin.write_all(&pdf).unwrap();
        stdin.write_all(&png).unwrap();
        let result = child.wait_with_output().unwrap();
        assert!(
            result.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn gradient_outlines_keep_solid_stroke_caps_joins_and_dash_geometry() {
    for style in [
        r#"stroke-linecap="round""#,
        r#"stroke-linecap="square""#,
        r#"stroke-linejoin="round""#,
        r#"stroke-linejoin="bevel""#,
        r#"stroke-dasharray="10 8" stroke-dashoffset="3" stroke-linecap="round""#,
    ] {
        let source = format!(
            r##"<svg width="100" height="100"><defs><linearGradient id="g"><stop stop-color="black"/><stop offset="1" stop-color="black"/></linearGradient></defs><rect width="100" height="100" fill="white"/><g stroke-width="16" {style}><path d="M20 70L50 20L80 70" fill="none" stroke="PAINT"/></g></svg>"##
        );
        let solid = terminal_png_rust::png::decode(
            &convert(&source.replace("PAINT", "black"), "png"),
            1024 * 1024,
        )
        .unwrap();
        let gradient = terminal_png_rust::png::decode(
            &convert(&source.replace("PAINT", "url(#g)"), "png"),
            1024 * 1024,
        )
        .unwrap();
        let different = solid
            .pixels
            .iter()
            .zip(&gradient.pixels)
            .filter(|(a, b)| a[0].abs_diff(b[0]) > 40)
            .count();
        assert!(
            different < 12,
            "{style}: {different} pixels lost their stroke geometry"
        );
    }
}
