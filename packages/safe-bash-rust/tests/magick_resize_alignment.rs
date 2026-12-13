use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn point_resize_uses_centered_samples_at_fractional_ratios() {
    let (mut shell, fs) = Shell::with_memory_fs();
    // Source indices selected by native ImageMagick -filter Point, including
    // exact boundary ties and reductions that do not divide the source width.
    for (size, indices) in [
        (3, vec![0, 1, 1, 2]),
        (6, vec![1, 3, 5]),
        (11, vec![2, 8]),
        (11, vec![5]),
        (7, vec![0, 0, 1, 2, 2, 3, 4, 4, 5, 6, 6]),
        (17, vec![2, 8, 14]),
        (9, vec![2, 6]),
    ] {
        for vertical in [false, true] {
            let source: Vec<_> = (0..size).flat_map(|i| [i as u8, 11, 197, 255]).collect();
            let (width, height, w, h) = if vertical {
                (1, size, 1, indices.len())
            } else {
                (size, 1, indices.len(), 1)
            };
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/source.png",
                &terminal_png_rust::png::encode(width, height, &source).unwrap(),
                &Default::default(),
            ))
            .unwrap();
            let command =
                format!("magick /source.png -filter point -resize {w}x{h}! -depth 8 rgba:/out");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            let expected: Vec<_> = indices.iter().flat_map(|&i| [i, 11, 197, 255]).collect();
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                expected,
                "{width}x{height}: {command}"
            );
        }
    }
}

#[test]
fn enlarging_one_axis_preserves_rows_or_columns_on_the_other() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for alpha in [1, 127, 255] {
        let red = [255, 0, 0, alpha];
        let blue = [0, 0, 255, alpha];
        for columns in [false, true] {
            let source = if columns {
                [red, blue, red, blue]
            } else {
                [red, red, blue, blue]
            };
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/source.png",
                &terminal_png_rust::png::encode(2, 2, &source.concat()).unwrap(),
                &Default::default(),
            ))
            .unwrap();
            // These interpolating filters preserve unchanged rows/columns in
            // native ImageMagick. Mitchell intentionally softens them instead.
            for filter in ["point", "triangle", "catrom", "lanczos2", "lanczos"] {
                for size in [3, 4, 7, 9] {
                    let (width, height) = if columns { (2, size) } else { (size, 2) };
                    let expected: Vec<_> = (0..height)
                        .flat_map(|y| {
                            (0..width).flat_map(move |x| {
                                if (columns && x == 0) || (!columns && y == 0) {
                                    red
                                } else {
                                    blue
                                }
                            })
                        })
                        .collect();
                    let command = format!(
                        "magick /source.png -filter {filter} -resize {width}x{height}! -depth 8 rgba:/out"
                    );
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                            .unwrap(),
                        expected,
                        "alpha {alpha}, {command}"
                    );
                }
            }
        }
    }
}

#[test]
fn linear_enlargement_samples_pixel_centers_on_both_axes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for alpha in [1, 127, 255] {
        let source = [255, 0, 0, alpha, 0, 0, 255, alpha];
        // Independent reference: native ImageMagick -filter Triangle -resize 4x1!.
        let expected = [
            255, 0, 0, alpha, 191, 0, 64, alpha, 64, 0, 191, alpha, 0, 0, 255, alpha,
        ];
        for (width, height) in [(2, 1), (1, 2)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/source.png",
                &terminal_png_rust::png::encode(width, height, &source).unwrap(),
                &Default::default(),
            ))
            .unwrap();
            let command = format!(
                "magick /source.png -filter triangle -resize {}x{}! -depth 8 rgba:/out",
                width * 2,
                height * 2
            );
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            let expected: Vec<_> = if width == 2 {
                expected.repeat(2)
            } else {
                expected
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .flat_map(|p| p.repeat(2))
                    .collect()
            };
            assert_eq!(output, expected, "alpha {alpha}, {command}");
        }
    }
}
