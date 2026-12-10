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
        ("paint-servers-pattern-simple-case", include_str!("fixtures/resvg-patterns/paint-servers-pattern-simple-case.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-simple-case.png").as_slice()),
        ("paint-servers-pattern-with-x-and-y", include_str!("fixtures/resvg-patterns/paint-servers-pattern-with-x-and-y.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-with-x-and-y.png").as_slice()),
        ("paint-servers-pattern-patternUnits=objectBoundingBox", include_str!("fixtures/resvg-patterns/paint-servers-pattern-patternUnits=objectBoundingBox.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-patternUnits=objectBoundingBox.png").as_slice()),
        ("paint-servers-pattern-patternUnits=objectBoundingBox-with-percent", include_str!("fixtures/resvg-patterns/paint-servers-pattern-patternUnits=objectBoundingBox-with-percent.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-patternUnits=objectBoundingBox-with-percent.png").as_slice()),
        ("paint-servers-pattern-patternUnits=userSpaceOnUse-with-percent", include_str!("fixtures/resvg-patterns/paint-servers-pattern-patternUnits=userSpaceOnUse-with-percent.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-patternUnits=userSpaceOnUse-with-percent.png").as_slice()),
        ("paint-servers-pattern-patternContentUnits=objectBoundingBox", include_str!("fixtures/resvg-patterns/paint-servers-pattern-patternContentUnits=objectBoundingBox.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-patternContentUnits=objectBoundingBox.png").as_slice()),
        ("paint-servers-pattern-patternContentUnits-with-viewBox", include_str!("fixtures/resvg-patterns/paint-servers-pattern-patternContentUnits-with-viewBox.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-patternContentUnits-with-viewBox.png").as_slice()),
        ("paint-servers-pattern-with-viewBox", include_str!("fixtures/resvg-patterns/paint-servers-pattern-with-viewBox.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-with-viewBox.png").as_slice()),
        ("paint-servers-pattern-preserveAspectRatio", include_str!("fixtures/resvg-patterns/paint-servers-pattern-preserveAspectRatio.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-preserveAspectRatio.png").as_slice()),
        ("paint-servers-pattern-with-patternTransform", include_str!("fixtures/resvg-patterns/paint-servers-pattern-with-patternTransform.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-with-patternTransform.png").as_slice()),
        ("paint-servers-pattern-transform-and-patternTransform", include_str!("fixtures/resvg-patterns/paint-servers-pattern-transform-and-patternTransform.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-transform-and-patternTransform.png").as_slice()),
        ("paint-servers-pattern-patternTransform-via-href", include_str!("fixtures/resvg-patterns/paint-servers-pattern-patternTransform-via-href.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-patternTransform-via-href.png").as_slice()),
        ("paint-servers-pattern-attributes-via-xlink-href", include_str!("fixtures/resvg-patterns/paint-servers-pattern-attributes-via-xlink-href.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-attributes-via-xlink-href.png").as_slice()),
        ("paint-servers-pattern-children-via-xlink-href", include_str!("fixtures/resvg-patterns/paint-servers-pattern-children-via-xlink-href.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-children-via-xlink-href.png").as_slice()),
        ("paint-servers-pattern-everything-via-xlink-href", include_str!("fixtures/resvg-patterns/paint-servers-pattern-everything-via-xlink-href.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-everything-via-xlink-href.png").as_slice()),
        ("paint-servers-pattern-viewBox-via-xlink-href", include_str!("fixtures/resvg-patterns/paint-servers-pattern-viewBox-via-xlink-href.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-viewBox-via-xlink-href.png").as_slice()),
        ("paint-servers-pattern-out-of-order-referencing", include_str!("fixtures/resvg-patterns/paint-servers-pattern-out-of-order-referencing.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-out-of-order-referencing.png").as_slice()),
        ("paint-servers-pattern-nested-objectBoundingBox", include_str!("fixtures/resvg-patterns/paint-servers-pattern-nested-objectBoundingBox.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-nested-objectBoundingBox.png").as_slice()),
        ("paint-servers-pattern-pattern-on-child", include_str!("fixtures/resvg-patterns/paint-servers-pattern-pattern-on-child.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-pattern-on-child.png").as_slice()),
        ("paint-servers-pattern-shared-with-objectBoundingBox-gradient", include_str!("fixtures/resvg-patterns/paint-servers-pattern-shared-with-objectBoundingBox-gradient.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-shared-with-objectBoundingBox-gradient.png").as_slice()),
        ("paint-servers-pattern-display=none-on-child", include_str!("fixtures/resvg-patterns/paint-servers-pattern-display=none-on-child.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-display=none-on-child.png").as_slice()),
        ("paint-servers-pattern-no-children", include_str!("fixtures/resvg-patterns/paint-servers-pattern-no-children.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-no-children.png").as_slice()),
        ("paint-servers-pattern-missing-width", include_str!("fixtures/resvg-patterns/paint-servers-pattern-missing-width.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-missing-width.png").as_slice()),
        ("paint-servers-pattern-missing-height", include_str!("fixtures/resvg-patterns/paint-servers-pattern-missing-height.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-missing-height.png").as_slice()),
        ("paint-servers-pattern-tiny-pattern-upscaled", include_str!("fixtures/resvg-patterns/paint-servers-pattern-tiny-pattern-upscaled.svg"), include_bytes!("fixtures/resvg-patterns/paint-servers-pattern-tiny-pattern-upscaled.png").as_slice()),
        ("painting-fill-opacity-with-pattern", include_str!("fixtures/resvg-patterns/painting-fill-opacity-with-pattern.svg"), include_bytes!("fixtures/resvg-patterns/painting-fill-opacity-with-pattern.png").as_slice()),
        ("painting-stroke-opacity-with-pattern", include_str!("fixtures/resvg-patterns/painting-stroke-opacity-with-pattern.svg"), include_bytes!("fixtures/resvg-patterns/painting-stroke-opacity-with-pattern.png").as_slice()),
        ("painting-stroke-pattern", include_str!("fixtures/resvg-patterns/painting-stroke-pattern.svg"), include_bytes!("fixtures/resvg-patterns/painting-stroke-pattern.png").as_slice()),
]
}

#[test]
fn original_resvg_pattern_fills_and_strokes() {
    let mut failures = Vec::new();
    for (name, source, png) in fixtures() {
        let expected = terminal_png_rust::png::decode(png, 16 * 1024 * 1024).unwrap();
        let source = source.replacen(
            "<svg ",
            &format!(
                "<svg width=\"{}\" height=\"{}\" ",
                expected.width, expected.height
            ),
            1,
        );
        eprintln!("fixture: {name}");
        let actual =
            terminal_png_rust::png::decode(&convert(&source, "png"), 16 * 1024 * 1024).unwrap();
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
        // resvg samples raster tiles; this renderer keeps vector edges. Allow
        // antialiasing differences only near edges, while checking every flat
        // 3x3 reference neighborhood against the original pixels.
        let w = expected.width as usize;
        let h = expected.height as usize;
        for y in 1..h - 1 {
            for x in 1..w - 1 {
                let pixel = expected.pixels[y * w + x];
                if (y - 1..=y + 1).all(|row| {
                    (x - 1..=x + 1).all(|column| expected.pixels[row * w + column] == pixel)
                }) {
                    let other = actual.pixels[y * w + x];
                    for channel in 0..4 {
                        let a = if channel == 3 {
                            i32::from(pixel[3])
                        } else {
                            i32::from(pixel[channel]) * i32::from(pixel[3]) / 255
                        };
                        let b = if channel == 3 {
                            i32::from(other[3])
                        } else {
                            i32::from(other[channel]) * i32::from(other[3]) / 255
                        };
                        assert!(
                            (a - b).abs() <= 3,
                            "{name}: interior ({x},{y}) {pixel:?} != {other:?}"
                        );
                    }
                }
            }
        }
        eprintln!("{name}: {mean:?}");
        if mean.iter().any(|&v| v >= 6.) {
            failures.push((name, mean));
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}

#[test]
fn cyclic_external_and_excessive_patterns_fail_without_replacing_output() {
    for pattern in [
        r##"<pattern id="p" href="#p" width="1" height="1"/>"##,
        r##"<pattern id="p" href="https://example.invalid/pattern.svg#p"/>"##,
        r##"<pattern id="p" width="1" height="1"><rect width="1" height="1" fill="url(#p)"/></pattern>"##,
        r##"<pattern id="p" width="1e-30" height="1e-30"><rect width="1" height="1"/></pattern>"##,
        r##"<pattern id="p" patternUnits="userSpaceOnUse" patternTransform="scale(1e-5)" width="1" height="1"><rect width="1" height="1"/></pattern>"##,
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let source = format!(
            r##"<svg width="100" height="100"><defs>{pattern}</defs><rect width="100" height="100" fill="url(#p)"/></svg>"##
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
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
        assert_ne!(result.exit_code, 0, "{pattern}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"existing"
        );
    }
}

#[test]
fn pattern_opacity_applies_once_to_overlapping_contents_and_later_paint_is_unchanged() {
    let source = r##"<svg width="80" height="40"><defs><pattern id="p" patternUnits="userSpaceOnUse" width="40" height="40"><rect width="30" height="40" fill="red"/><rect x="10" width="30" height="40" fill="blue"/></pattern></defs><rect width="80" height="40" fill="url(#p)" fill-opacity=".5"/><rect x="70" width="10" height="40" fill="green"/></svg>"##;
    let image = terminal_png_rust::png::decode(&convert(source, "png"), 16 * 1024 * 1024).unwrap();
    for (x, color) in [
        (5, [255, 0, 0]),
        (20, [0, 0, 255]),
        (45, [255, 0, 0]),
        (60, [0, 0, 255]),
    ] {
        let pixel = image.pixels[20 * 80 + x];
        assert_eq!(&pixel[..3], &color);
        assert!(pixel[3].abs_diff(128) <= 1, "{pixel:?}");
    }
    assert_eq!(image.pixels[20 * 80 + 75], [0, 128, 0, 255]);
}

#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_matches_original_resvg_patterns() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    for (name, source, png) in fixtures() {
        let expected = terminal_png_rust::png::decode(png, 16 * 1024 * 1024).unwrap();
        let source = source.replacen(
            "<svg ",
            &format!(
                "<svg width=\"{}\" height=\"{}\" ",
                expected.width, expected.height
            ),
            1,
        );
        let pdf = convert(&source, "pdf");
        let mut child = Command::new("python3")
            .args([
                "-c",
                r#"
import sys,io,pypdfium2 as pdfium
from PIL import Image,ImageChops,ImageStat
length=int(sys.stdin.buffer.readline());p=pdfium.PdfDocument(sys.stdin.buffer.read(length))
e=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA')
# Supersample vector coverage so subpixel repeated tiles are not aliased by PDFium.
a=p[0].render(scale=16/3).to_pil().convert('RGB').resize(e.size,Image.Resampling.BOX)
b=Image.new('RGBA',e.size,'white');b.alpha_composite(e);b=b.convert('RGB')
assert a.size==b.size
mean=ImageStat.Stat(ImageChops.difference(a,b)).mean
# Repeated raster tiles and vector forms differ at antialiased edges.
# Require exact flat interiors as well as a bounded whole-image difference.
width,height=b.size
ref=list(b.getdata());actual=list(a.getdata())
for y in range(1,height-1):
 for x in range(1,width-1):
  pixel=ref[y*width+x]
  if all(ref[row*width+col]==pixel for row in range(y-1,y+2) for col in range(x-1,x+2)):
   assert max(abs(v-w) for v,w in zip(pixel,actual[y*width+x]))<=3,(x,y,pixel,actual[y*width+x])
assert max(mean)<6,mean
"#,
            ])
            .stdin(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.as_mut().unwrap();
        writeln!(stdin, "{}", pdf.len()).unwrap();
        stdin.write_all(&pdf).unwrap();
        stdin.write_all(png).unwrap();
        let result = child.wait_with_output().unwrap();
        assert!(
            result.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn viewbox_overrides_content_units_for_zero_height_stroke_geometry() {
    let source = r##"<svg width="100" height="40"><defs><pattern id="p" patternUnits="userSpaceOnUse" patternContentUnits="objectBoundingBox" viewBox="0 0 20 20" width="20" height="20"><rect width="20" height="20" fill="green"/></pattern></defs><path d="M10 20H90" fill="none" stroke="PAINT" stroke-width="10"/></svg>"##;
    let actual = terminal_png_rust::png::decode(
        &convert(&source.replace("PAINT", "url(#p)"), "png"),
        16 * 1024 * 1024,
    )
    .unwrap();
    let expected = terminal_png_rust::png::decode(
        &convert(&source.replace("PAINT", "green"), "png"),
        16 * 1024 * 1024,
    )
    .unwrap();
    assert!(
        actual.pixels == expected.pixels,
        "Pattern stroke differs from solid stroke"
    );
}

#[test]
fn deeply_nested_pattern_contents_are_bounded_without_stack_overflow() {
    let mut source = String::from(r#"<svg width="100" height="100"><defs>"#);
    for i in 0..40 {
        source.push_str(&format!(r##"<pattern id="p{i}" width="1" height="1"><rect width="100" height="100" fill="url(#p{})"/></pattern>"##,i+1));
    }
    source.push_str(r##"<pattern id="p40" width="1" height="1"><rect width="100" height="100"/></pattern></defs><rect width="100" height="100" fill="url(#p0)"/></svg>"##);
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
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
    assert!(result.stderr.contains("nesting"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"existing"
    );
}

#[test]
fn round_strokes_visit_only_pattern_tiles_they_can_paint() {
    let (mut shell, fs) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 32 * 1024 * 1024,
        ..Default::default()
    });
    let source = r##"<svg width="792" height="612"><defs><mask id="m" maskUnits="userSpaceOnUse" x="194" y="194" width="204" height="132"><rect x="194" y="194" width="204" height="132" fill="white" fill-opacity=".5"/></mask><pattern id="p" patternUnits="userSpaceOnUse" x="194" y="194" width="204" height="132" viewBox="194 194 204 132"><g mask="url(#m)"><rect x="194" y="194" width="204" height="132" fill="blue"/></g></pattern></defs><rect x="200" y="200" width="192" height="120" fill="none" stroke="url(#p)" stroke-width="10" stroke-linejoin="round"/></svg>"##;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.svg",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf /in.svg -o /in.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell
        .exec("pdftoppm -png -r 96 -singlefile /in.pdf /out")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let image = terminal_png_rust::png::decode(
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
        8 * 1024 * 1024,
    )
    .unwrap();
    let pixel = image.pixels[250 * 792 + 200];
    assert!(
        pixel[0].abs_diff(127) <= 1 && pixel[1].abs_diff(127) <= 1 && pixel[2] == 255,
        "{pixel:?}"
    );
}

#[test]
fn svg_miter_limit_bevels_acute_joins_for_solid_and_pattern_paints() {
    let source = r##"<svg width="100" height="100"><defs><pattern id="p" width="1" height="1"><rect width="100" height="100" fill="blue"/></pattern></defs><path d="M35 80L50 30L65 80" fill="none" stroke="PAINT" stroke-width="10" JOIN/></svg>"##;
    for paint in ["blue", "url(#p)"] {
        let source = source.replace("PAINT", paint);
        let image = terminal_png_rust::png::decode(
            &convert(
                &source.replace("JOIN", r#"stroke-linejoin="miter" stroke-miterlimit="2""#),
                "png",
            ),
            1024 * 1024,
        )
        .unwrap();
        let bevel = terminal_png_rust::png::decode(
            &convert(&source.replace("JOIN", r#"stroke-linejoin="bevel""#), "png"),
            1024 * 1024,
        )
        .unwrap();
        assert!(
            image.pixels == bevel.pixels,
            "{paint}: miter limit did not bevel the acute join"
        );
    }
}
