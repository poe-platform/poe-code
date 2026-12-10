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
        1024 * 1024,
    )
    .unwrap()
}
fn shape(data: &str) -> String {
    format!(
        r#"<svg width="100" height="100"><path d="{data}" fill="green" stroke="blue" stroke-width="2"/></svg>"#
    )
}
#[test]
fn pie_and_doughnut_arcs_preserve_filled_quadrants_and_holes() {
    let image = render(&shape("M50 50L90 50A40 40 0 1 1 50 10Z"));
    assert_eq!(image.pixels[70 * 100 + 70], [0, 128, 0, 255]);
    assert_eq!(image.pixels[30 * 100 + 70][3], 0);
    let image = render(&shape(
        "M90 50A40 40 0 0 1 10 50A40 40 0 0 1 90 50L70 50A20 20 0 0 0 30 50A20 20 0 0 0 70 50Z",
    ));
    assert_eq!(image.pixels[50 * 100 + 50][3], 0);
    assert_eq!(image.pixels[80 * 100 + 50], [0, 128, 0, 255]);
}
#[test]
fn compact_flags_relative_arcs_and_signed_radii_match_explicit_paths() {
    for (a, b) in [
        ("M50 50h25a25 25 0 1125 25z", "M50 50h25a25 25 0 1 1 25 25z"),
        ("M10-20A5.5.3-4 010-.1", "M10 -20A5.5 0.3 -4 0 1 0 -0.1"),
        ("M20 50a-40-20 30 0 1 60 0Z", "M20 50A40 20 30 0 1 80 50Z"),
        ("M20 50A1 1 0 0 1 80 50Z", "M20 50A30 30 0 0 1 80 50Z"),
    ] {
        assert_eq!(render(&shape(a)).pixels, render(&shape(b)).pixels, "{a}");
    }
}
#[test]
fn zero_radii_become_lines_and_coincident_endpoints_omit_the_arc() {
    for data in [
        "M10 10A0 20 30 1 1 90 10L50 80Z",
        "M10 10A20 0 30 0 0 90 10L50 80Z",
        "M10 10A20 20 0 1 1 10 10L90 10L50 80Z",
    ] {
        assert_eq!(
            render(&shape(data)).pixels,
            render(&shape("M10 10L90 10L50 80Z")).pixels
        );
    }
}
fn fixtures() -> [(&'static str, &'static [u8]); 8] {
    macro_rules! fixture {
        ($name:literal) => {
            (
                include_str!(concat!("fixtures/resvg-arcs/", $name, ".svg")),
                include_bytes!(concat!("fixtures/resvg-arcs/", $name, ".png")).as_slice(),
            )
        };
    }
    [
        fixture!("M-A"),
        fixture!("M-A-s"),
        fixture!("M-A-t"),
        fixture!("M-A-trimmed"),
        fixture!("M-L-Z-A"),
        fixture!("no-commawsp-after-sweep-flag"),
        fixture!("no-commawsp-between-and-after-arc-flags"),
        fixture!("no-commawsp-between-arc-flags"),
    ]
}
#[test]
fn original_resvg_arc_geometry_and_compact_flags_match_reference_pixels() {
    for (source, expected) in fixtures() {
        let expected = terminal_png_rust::png::decode(expected, 1024 * 1024).unwrap();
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
        for y in (4..actual.height - 4).step_by(3) {
            for x in (4..actual.width - 4).step_by(3) {
                let p = expected.pixels[y * expected.width + x];
                if [-3isize, 0, 3].iter().all(|dy| {
                    [-3isize, 0, 3].iter().all(|dx| {
                        expected.pixels[(y as isize + dy) as usize * expected.width
                            + (x as isize + dx) as usize]
                            == p
                    })
                }) {
                    let a = actual.pixels[y * actual.width + x];
                    if a[3] == 0 && p[3] == 0 {
                        continue;
                    }
                    assert!(
                        a.iter().zip(p).all(|(&a, b)| a.abs_diff(b) <= 2),
                        "{x},{y}: {a:?} != {p:?}"
                    );
                }
            }
        }
    }
}
#[test]
fn malformed_paths_and_excessive_geometry_preserve_the_destination() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for data in [
        "M10 10A20 20 0 2 0 90 90",
        "M10 10A20 20 0 0 -1 90 90",
        "M10 10A20 20 0 1 1 90",
        "M10 10A20 20 0 0.5 1 90 90",
        "M1 0A1e100 1e100 0 1 1 0 1",
        "m1e308 0c1e308 0 -1e308 0 -1e308 0",
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.svg",
            shape(data).as_bytes(),
            &Default::default(),
        ))
        .unwrap();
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
        assert_ne!(result.exit_code, 0, "{data}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
}

#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_matches_original_resvg_arc_fixtures() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    for (source, png) in fixtures() {
        let expected = terminal_png_rust::png::decode(png, 1024 * 1024).unwrap();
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
        let mut child = Command::new("python3").args(["-c", r#"
import io,sys,pypdfium2 as pdfium
from PIL import Image
length=int(sys.stdin.buffer.readline())
pdf=pdfium.PdfDocument(sys.stdin.buffer.read(length))
actual=pdf[0].render(scale=4/3).to_pil().convert('RGB')
expected=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGBA')
background=Image.new('RGBA',expected.size,'white');background.alpha_composite(expected);expected=background.convert('RGB')
assert actual.size==expected.size
checked=0
for y in range(4,expected.height-4,3):
 for x in range(4,expected.width-4,3):
  p=expected.getpixel((x,y))
  if all(expected.getpixel((x+dx,y+dy))==p for dx in [-3,0,3] for dy in [-3,0,3]):
   a=actual.getpixel((x,y))
   assert all(abs(v-w)<=2 for v,w in zip(a,p)),(x,y,a,p)
   checked+=1
assert checked>1000,checked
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
