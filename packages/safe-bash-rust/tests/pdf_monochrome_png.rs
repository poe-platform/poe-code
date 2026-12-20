use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};

const INPUT: &[u8] = include_bytes!("fixtures/monochrome-gray.pdf");

fn render(command: &str, failure: &str) -> Vec<u8> {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/input.pdf".as_slice(), INPUT),
        (b"/page.png", b"KEEP"),
        (b"/unrelated", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut limits = ShellLimits::default();
    match failure {
        "memory" => limits.max_memory_bytes = 32,
        "output" => limits.max_output_bytes = 32,
        _ => (),
    }
    let budget = ExecutionBudget::new(limits, None);
    if failure == "cancel" {
        budget.cancel_token.cancel();
    }
    let args = [
        "-png",
        "-mono",
        "-r",
        "72",
        "-singlefile",
        "/input.pdf",
        "/page",
    ]
    .map(str::to_owned);
    let result = try_run_archive_command(
        command,
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code == 0, failure.is_empty(), "{result:?}");
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (path, bytes) in [(b"/input.pdf".as_slice(), INPUT), (b"/unrelated", b"KEEP")] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
    let png = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/page.png",
        &Default::default(),
    ))
    .unwrap();
    if !failure.is_empty() {
        assert_eq!(png, b"KEEP");
    } else {
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty(), "{}", result.stderr);
    }
    png
}

#[test]
fn splash_monochrome_png_matches_recorded_poppler_midtone_patterns() {
    let png = render("pdftoppm", "");
    assert_eq!(&png[24..26], &[8, 2], "RGB8 PNG");
    let image = terminal_png_rust::png::decode(&png, 1_000_000).unwrap();
    assert_eq!((image.width, image.height), (104, 24));
    // Poppler 24.02.0 at 72 DPI: white-pixel rows of each repeating 4x4 tile.
    // Source DeviceGray fills: 0, .25, .5, .75, 1; 16x16, with 4px white gaps.
    let tiles = [
        [0b0000, 0b0000, 0b0000, 0b0000],
        [0b1010, 0b0000, 0b1010, 0b0000],
        [0b1010, 0b0101, 0b1010, 0b0101],
        [0b1010, 0b1111, 0b1010, 0b1111],
        [0b1111, 0b1111, 0b1111, 0b1111],
    ];
    let mut white_counts = [0; 5];
    for (i, pixel) in image.pixels.iter().enumerate() {
        let (x, y) = (i % 104, i / 104);
        let patch = (4..20)
            .contains(&y)
            .then(|| (0..5).find(|&p| (4 + 20 * p..20 + 20 * p).contains(&x)))
            .flatten();
        let value = if let Some(p) = patch {
            let white = tiles[p][y % 4] & (8 >> (x % 4)) != 0;
            white_counts[p] += usize::from(pixel[0] == 255);
            if white { 255 } else { 0 }
        } else {
            255
        };
        assert_eq!(*pixel, [value, value, value, 255], "({x}, {y})");
    }
    assert_eq!(white_counts, [0, 64, 128, 192, 256]);
}

#[test]
fn cairo_monochrome_png_keeps_rounded_threshold_and_one_bit_samples() {
    let png = render("pdftocairo", "");
    assert_eq!(&png[24..26], &[1, 0], "grayscale PNG1");
    let image = terminal_png_rust::png::decode(&png, 1_000_000).unwrap();
    assert_eq!((image.width, image.height), (104, 24));
    for (i, pixel) in image.pixels.iter().enumerate() {
        let (x, y) = (i % 104, i / 104);
        let black = (4..20).contains(&y) && ((4..20).contains(&x) || (24..40).contains(&x));
        let value = if black { 0 } else { 255 };
        assert_eq!(*pixel, [value, value, value, 255], "({x}, {y})");
    }
}

#[test]
fn monochrome_png_failures_preserve_output_and_release_admission() {
    for failure in ["memory", "output", "cancel"] {
        render("pdftoppm", failure);
    }
}
