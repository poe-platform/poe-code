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
        4 * 1024 * 1024,
    )
    .unwrap()
}
fn near(a: [u8; 4], b: [u8; 4]) {
    assert!(
        a.iter().zip(b).all(|(&a, b)| a.abs_diff(b) <= 2),
        "{a:?} != {b:?}"
    );
}
#[test]
fn a_group_composites_once_after_its_overlapping_children() {
    let image = render(
        r#"<svg width="100" height="80"><g opacity=".5"><rect width="60" height="80" fill="red"/><rect x="40" width="40" height="80" fill="blue"/></g><rect x="80" width="20" height="80" fill="green"/></svg>"#,
    );
    near(image.pixels[30 * 100 + 20], [255, 0, 0, 128]);
    near(image.pixels[30 * 100 + 50], [0, 0, 255, 128]);
    near(image.pixels[30 * 100 + 70], [0, 0, 255, 128]);
    near(image.pixels[30 * 100 + 90], [0, 128, 0, 255]);
}
#[test]
fn root_nested_and_paint_opacities_compose_without_inheriting_group_alpha() {
    let image = render(
        r#"<svg width="100" height="80" opacity="50%"><rect width="100" height="80" fill="blue"/><g opacity=".5"><rect width="40" height="80" fill="red"/><g opacity=".5"><rect x="40" width="40" height="80" fill="red"/></g></g></svg>"#,
    );
    near(image.pixels[30 * 100 + 20], [128, 0, 128, 128]);
    near(image.pixels[30 * 100 + 50], [64, 0, 191, 128]);
    near(image.pixels[30 * 100 + 90], [0, 0, 255, 128]);
    let image = render(
        r#"<svg width="100" height="80"><rect x="10" y="10" width="60" height="60" fill="red" fill-opacity=".5" stroke="blue" stroke-width="20" opacity=".5"/></svg>"#,
    );
    near(image.pixels[30 * 100 + 30], [255, 0, 0, 64]);
    near(image.pixels[30 * 100 + 15], [0, 0, 255, 128]);
    near(image.pixels[30 * 100 + 5], [0, 0, 255, 128]);
}
#[test]
fn transformed_groups_preserve_paint_outside_geometry_bounds() {
    let body = r#"<g transform="translate(160 100) rotate(33) scale(.7 1.1)"><g OPACITY><path d="M-160 -60 L80 60" stroke="red" stroke-width="35" stroke-linecap="square"/><text x="-210" y="10" font-size="40" font-style="italic">Wide text</text></g></g>"#;
    let opaque = render(&format!(
        r#"<svg width="240" height="180">{}</svg>"#,
        body.replace("OPACITY", "")
    ));
    let translucent = render(&format!(
        r#"<svg width="240" height="180">{}</svg>"#,
        body.replace("OPACITY", "opacity='.5'")
    ));
    for (a, b) in translucent.pixels.iter().zip(&opaque.pixels) {
        if b[3] == 255 {
            near(*a, [b[0], b[1], b[2], 128]);
        }
    }
}
#[test]
fn opacity_inside_luminance_masks_retains_color_and_group_coverage() {
    let image = render(
        r#"<svg width="100" height="80"><defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="80"><g opacity=".5"><rect width="60" height="80" fill="red"/><rect x="40" width="60" height="80" fill="white"/></g></mask></defs><rect width="100" height="80" fill="blue" mask="url(#m)" opacity=".5"/></svg>"#,
    );
    near(image.pixels[30 * 100 + 20], [0, 0, 255, 14]);
    near(image.pixels[30 * 100 + 50], [0, 0, 255, 64]);
    near(image.pixels[30 * 100 + 80], [0, 0, 255, 64]);
}

fn fixtures() -> [(&'static str, &'static [u8]); 8] {
    macro_rules! fixture {
        ($name:literal) => {
            (
                include_str!(concat!("fixtures/resvg-group-opacity/", $name, ".svg")),
                include_bytes!(concat!("fixtures/resvg-group-opacity/", $name, ".png")).as_slice(),
            )
        };
    }
    [
        fixture!("feFlood-with-opacity-on-target-element"),
        fixture!("opacity-50percent"),
        fixture!("opacity-clamp-value-1"),
        fixture!("opacity-group-opacity"),
        fixture!("opacity-mixed-group-opacity"),
        fixture!("opacity-on-the-root-svg"),
        fixture!("svg-nested-svg-with-transform-and-opacity"),
        fixture!("use-opacity-inheritance"),
    ]
}
#[test]
fn original_resvg_group_opacity_cases_match_reference_pixels() {
    for (source, expected) in fixtures() {
        let expected = terminal_png_rust::png::decode(expected, 4 * 1024 * 1024).unwrap();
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
        for y in (4..expected.height - 4).step_by(3) {
            for x in (4..expected.width - 4).step_by(3) {
                let p = expected.pixels[y * expected.width + x];
                if [-3isize, 0, 3].iter().all(|dy| {
                    [-3isize, 0, 3].iter().all(|dx| {
                        expected.pixels[(y as isize + dy) as usize * expected.width
                            + (x as isize + dx) as usize]
                            == p
                    })
                }) {
                    let a = actual.pixels[y * actual.width + x];
                    if a[3] != 0 || p[3] != 0 {
                        near(a, p);
                    }
                }
            }
        }
    }
}

#[test]
fn image_documents_raster_alpha_and_use_instances_keep_independent_opacity() {
    use safe_bash_rust::commands::archive::base64_encode;
    let vector = base64_encode(br#"<svg width="20" height="80" opacity=".5"><rect width="20" height="80" fill="red"/><rect width="20" height="80" fill="blue"/></svg>"#);
    let raster = base64_encode(&terminal_png_rust::png::encode(1, 1, &[0, 128, 0, 128]).unwrap());
    let image = render(&format!(
        r##"<svg width="100" height="80"><defs><rect id="r" width="20" height="80" fill="red" opacity=".5"/></defs><use href="#r" x="10" opacity=".5"/><image x="40" width="20" height="80" opacity=".5" href="data:image/svg+xml;base64,{vector}"/><image x="70" width="20" height="80" opacity=".5" href="data:image/png;base64,{raster}"/></svg>"##
    ));
    near(image.pixels[30 * 100 + 20], [255, 0, 0, 64]);
    near(image.pixels[30 * 100 + 50], [0, 0, 255, 64]);
    near(image.pixels[30 * 100 + 80], [0, 128, 0, 64]);
}
#[test]
fn clamped_zero_and_invalid_opacity_preserve_export_boundaries() {
    let image = render(
        r#"<svg width="100" height="80"><g opacity="200%"><rect width="30" height="80" fill="red"/></g><g opacity="-.5"><rect x="30" width="30" height="80"/></g><g transform="scale(0)"><g opacity=".5"><rect width="100" height="80"/></g></g></svg>"#,
    );
    near(image.pixels[30 * 100 + 20], [255, 0, 0, 255]);
    assert_eq!(image.pixels[30 * 100 + 50][3], 0);
    let (mut shell, fs) = Shell::with_memory_fs();
    for value in ["NaN", "inf", "1e999", "broken"] {
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", format!(r#"<svg width="100" height="80"><g opacity="{value}"><rect width="30" height="80"/></g></svg>"#).as_bytes(), &Default::default())).unwrap();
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
        assert_ne!(result.exit_code, 0, "{value}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
}
#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_matches_original_resvg_opacity_fixtures() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    for (source, png) in fixtures() {
        let expected = terminal_png_rust::png::decode(png, 4 * 1024 * 1024).unwrap();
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
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let pdf =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
        let mut child=Command::new("python3").args(["-c",r#"
import io,sys,pypdfium2 as pdfium
from PIL import Image
length=int(sys.stdin.buffer.readline());pdf=pdfium.PdfDocument(sys.stdin.buffer.read(length))
a=pdf[0].render(scale=4/3).to_pil().convert('RGB');p=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA')
e=Image.new('RGBA',p.size,'white');e.alpha_composite(p);e=e.convert('RGB');assert a.size==e.size
count=0
for y in range(4,e.height-4,3):
 for x in range(4,e.width-4,3):
  p=e.getpixel((x,y))
  if all(e.getpixel((x+dx,y+dy))==p for dx in [-3,0,3] for dy in [-3,0,3]):
   actual=a.getpixel((x,y));assert all(abs(v-w)<=2 for v,w in zip(actual,p)),(x,y,actual,p)
   count+=1
assert count>1000,count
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

#[test]
fn transparent_text_stays_searchable_and_group_work_is_bounded() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.svg", br#"<svg width="300" height="80"><g opacity=".5"><text x="10" y="35" opacity=".5">Quarterly forecast</text></g></svg>"#, &Default::default())).unwrap();
    let result = shell
        .exec("rsvg-convert -f pdf /in.svg -o /out.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let result = shell.exec("pdftotext /out.pdf -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result.stdout.contains("Quarterly forecast"),
        "{}",
        result.stdout
    );
    let body = r#"<g opacity=".5"><rect width="10" height="10"/></g>"#.repeat(1000);
    let source = format!("<svg width=\"100\" height=\"80\">{body}</svg>");
    assert!(safe_bash_rust::document::svg_pages_to_pdf([Ok(source)], 16 * 1024).is_err());
}
