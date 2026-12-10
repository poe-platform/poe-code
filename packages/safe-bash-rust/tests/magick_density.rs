use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

fn input() -> Vec<u8> {
    let source = png::encode(3, 2, &[31, 73, 119, 255].repeat(6)).unwrap();
    let mut result = source[..33].to_vec();
    let mut phys = 2834u32.to_be_bytes().to_vec();
    phys.extend(5669u32.to_be_bytes());
    phys.push(1);
    result.extend(9u32.to_be_bytes());
    let start = result.len();
    result.extend(b"pHYs");
    result.extend(phys);
    result.extend(png::crc32(&result[start..]).to_be_bytes());
    result.extend(&source[33..]);
    result
}

fn resolution(source: &[u8]) -> Option<(u32, u32, u8)> {
    let mut chunks = &source[8..];
    while chunks.len() >= 12 {
        let len = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
        if &chunks[4..8] == b"pHYs" {
            return Some((
                u32::from_be_bytes(chunks[8..12].try_into().unwrap()),
                u32::from_be_bytes(chunks[12..16].try_into().unwrap()),
                chunks[16],
            ));
        }
        chunks = &chunks[len + 12..];
    }
    None
}

#[test]
fn density_matches_native_imagemagick_units_and_axes() {
    let original = input();
    let pixels = png::decode(&original, 1 << 20).unwrap().pixels;
    // Physical PNG resolution, independently checked with ImageMagick 7.1.2.
    for (options, expected) in [
        ("-density 300", (30000, 30000, 1)),
        ("-density 300x150", (30000, 15000, 1)),
        ("-units PixelsPerInch -density 300x150", (11811, 5905, 1)),
        ("-density 300x150 -units PixelsPerInch", (11811, 5905, 1)),
        ("-units PixelsPerCentimeter -density 30x60", (3000, 6000, 1)),
        ("-density 1.25x2.5", (125, 250, 1)),
        ("-density x150", (2834, 15000, 1)),
        ("-density 300%", (30000, 30000, 1)),
        ("-density -4x8", (0, 800, 1)),
    ] {
        for command in [
            format!("magick /in.png {options} /out.png"),
            format!("magick {options} /in.png /out.png"),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.png",
                &original,
                &Default::default(),
            ))
            .unwrap();
            let output = shell.exec(&command).unwrap();
            assert_eq!(output.exit_code, 0, "{command}: {}", output.stderr);
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                    .unwrap();
            assert_eq!(resolution(&bytes), Some(expected), "{command}");
            assert_eq!(
                png::decode(&bytes, 1 << 20).unwrap().pixels,
                pixels,
                "{command}"
            );
        }
    }
}

#[test]
fn invalid_density_does_not_publish_output() {
    for options in ["-density nonsense", "-density", "-units nonsense", "-units"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.png",
            &input(),
            &Default::default(),
        ))
        .unwrap();
        let output = shell
            .exec(&format!("magick /in.png {options} /out.png"))
            .unwrap();
        assert_ne!(output.exit_code, 0, "{options}");
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).is_err(),
            "{options}"
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.png",
            b"existing output",
            &Default::default(),
        ))
        .unwrap();
        let output = shell
            .exec(&format!("magick /in.png {options} /out.png"))
            .unwrap();
        assert_ne!(output.exit_code, 0, "{options}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(),
            b"existing output",
            "{options}"
        );
    }
}

#[test]
fn resolution_survives_roundtrips_and_density_reset() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &input(),
        &Default::default(),
    ))
    .unwrap();
    for (command, expected) in [
        ("magick /in.png /out.png", Some((2834, 5669, 1))),
        (
            "magick /in.png -density 300 +density /out.png",
            Some((30000, 30000, 1)),
        ),
        (
            "magick -density 300 +density /in.png /out.png",
            Some((2834, 5669, 1)),
        ),
        ("magick /in.png -density 0 /out.png", None),
        (
            "magick -size 3x2 xc:red -density 300x150 /out.png",
            Some((300, 150, 0)),
        ),
        (
            "magick -density 300x150 -units PixelsPerInch -size 3x2 xc:red /out.png",
            Some((11811, 5905, 1)),
        ),
    ] {
        let output = shell.exec(command).unwrap();
        assert_eq!(output.exit_code, 0, "{command}: {}", output.stderr);
        assert_eq!(
            resolution(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                    .unwrap()
            ),
            expected,
            "{command}"
        );
    }
}

#[test]
fn density_applies_to_mogrify_and_stack_writes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &input(),
        &Default::default(),
    ))
    .unwrap();
    let command = "magick /in.png -density 300x150 -write /first.png -density 60x30 -write /second.png /out.png";
    let output = shell.exec(command).unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    for (name, expected) in [
        ("/first.png", (30000, 15000, 1)),
        ("/second.png", (6000, 3000, 1)),
        ("/out.png", (6000, 3000, 1)),
    ] {
        assert_eq!(
            resolution(
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    (name).as_bytes(),
                    &Default::default()
                ))
                .unwrap()
            ),
            Some(expected),
            "{name}"
        );
    }
    let output = shell
        .exec("mogrify -units PixelsPerInch -density 150x300 /in.png")
        .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(
        resolution(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.png", &Default::default())).unwrap()
        ),
        Some((5905, 11811, 1))
    );
}

#[test]
fn jpeg_and_tiff_keep_both_axes_and_units() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &input(),
        &Default::default(),
    ))
    .unwrap();
    for ext in ["jpeg", "tiff"] {
        for (unit, x, y) in [("PixelsPerInch", 300, 150), ("PixelsPerCentimeter", 30, 60)] {
            let command = format!(
                "magick /in.png -units {unit} -density {x}x{y} /out.{ext}; magick /out.{ext} /back.png"
            );
            let output = shell.exec(&command).unwrap();
            assert_eq!(output.exit_code, 0, "{command}: {}", output.stderr);
            let expected = if unit == "PixelsPerInch" {
                (11811, 5905, 1)
            } else {
                (3000, 6000, 1)
            };
            assert_eq!(
                resolution(
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/back.png",
                        &Default::default()
                    ))
                    .unwrap()
                ),
                Some(expected),
                "{command}"
            );
        }
    }
}

#[test]
fn density_does_not_reinterpret_raw_pixel_bytes_as_metadata() {
    // These are pixel samples, even though their first bytes form a TIFF header.
    let mut pixels = terminal_png_rust::image_header::encode_exif(1, 72);
    pixels.resize(pixels.len().next_multiple_of(4), 0);
    let source = png::encode(1, pixels.len() as u32 / 4, &pixels).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let output = shell.exec("magick /in.png -density 300 rgba:/out").unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        pixels
    );
}

#[test]
fn physical_png_resolution_does_not_drift_on_repeated_edits() {
    let mut source = input();
    let at = source.windows(4).position(|s| s == b"pHYs").unwrap();
    source[at + 4..at + 8].copy_from_slice(&29u32.to_be_bytes());
    let crc = png::crc32(&source[at..at + 13]);
    source[at + 13..at + 17].copy_from_slice(&crc.to_be_bytes());
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &source,
        &Default::default(),
    ))
    .unwrap();
    for options in ["", "-flip", "-rotate 90", "-extent 8x8", "-units Undefined"] {
        let output = shell
            .exec(&format!("magick /in.png {options} /in.png"))
            .unwrap();
        assert_eq!(output.exit_code, 0, "{options}: {}", output.stderr);
        assert_eq!(
            resolution(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.png", &Default::default()))
                    .unwrap()
            ),
            Some((29, 5669, 1)),
            "{options}"
        );
    }
}

#[test]
fn tiff_pages_and_appends_keep_their_resolution() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &input(),
        &Default::default(),
    ))
    .unwrap();
    let output=shell.exec("magick /in.png -density 300x150 /one.png; magick /in.png -density 60x30 /two.png; magick /one.png /two.png /pages.tiff; magick /pages.tiff /page-%d.png; magick /one.png /two.png +append /joined.png").unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    for (path, expected) in [
        ("/page-0.png", (30000, 15000, 1)),
        ("/page-1.png", (6000, 3000, 1)),
        ("/joined.png", (30000, 15000, 1)),
    ] {
        assert_eq!(
            resolution(
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    (path).as_bytes(),
                    &Default::default()
                ))
                .unwrap()
            ),
            Some(expected),
            "{path}"
        );
    }
}

#[test]
fn resolution_inspection_reports_both_axes_and_units() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.png",
        &input(),
        &Default::default(),
    ))
    .unwrap();
    let output = shell
        .exec("magick /in.png -density 300x150 /out.png; identify -format '%x|%y|%U' /out.png")
        .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(output.stdout, "300|150|PixelsPerCentimeter");
    let output = shell
        .exec("sips -1 -g dpiWidth -g dpiHeight /out.png")
        .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(
        output.stdout,
        "/out.png|dpiWidth: 762.000|dpiHeight: 381.000|\n"
    );
    let mut source = input();
    let at = source.windows(4).position(|s| s == b"pHYs").unwrap();
    source[at + 4..at + 8].copy_from_slice(&1u32.to_be_bytes());
    let crc = png::crc32(&source[at..at + 13]);
    source[at + 13..at + 17].copy_from_slice(&crc.to_be_bytes());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/small.png",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let output = shell.exec("sips -1 -g dpiWidth /small.png").unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(output.stdout, "/small.png|dpiWidth: 1.000|\n");
    let output = shell.exec("magick -size 3x2 xc:red /plain.jpeg").unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    let mut jpeg = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/plain.jpeg",
        &Default::default(),
    ))
    .unwrap();
    let at = jpeg.windows(5).position(|s| s == b"JFIF\0").unwrap();
    jpeg[at + 7..at + 12].copy_from_slice(&[0, 0, 1, 0, 1]);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/plain.jpeg",
        &jpeg,
        &Default::default(),
    ))
    .unwrap();
    let output = shell
        .exec("identify -format '%x|%y|%U' /plain.jpeg")
        .unwrap();
    assert_eq!(output.exit_code, 0, "{}", output.stderr);
    assert_eq!(output.stdout, "72|72|Undefined");
}
