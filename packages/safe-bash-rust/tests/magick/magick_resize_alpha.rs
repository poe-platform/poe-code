use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn resize_preserves_uniform_translucent_color() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for alpha in 1..=255 {
        let pixel = [199, 101, 53, alpha];
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.png",
            &terminal_png_rust::png::encode(4, 4, &pixel.repeat(16)).unwrap(),
            &Default::default(),
        ))
        .unwrap();
        for filter in [
            "point", "triangle", "cubic", "mitchell", "lanczos2", "lanczos",
        ] {
            for (width, height) in [(1, 1), (2, 3), (8, 8), (1, 8), (8, 1)] {
                let command = format!(
                    "magick /source.png -filter {filter} -resize {width}x{height}! -depth 8 rgba:/out"
                );
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                        .unwrap(),
                    pixel.repeat(width * height),
                    "alpha {alpha}, {command}"
                );
            }
        }
    }
}

#[test]
fn point_resize_preserves_source_samples_including_hidden_color() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let pixels = [
        [199, 101, 53, 1],
        [29, 41, 73, 0],
        [91, 87, 13, 5],
        [2, 3, 4, 254],
    ];
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.png",
        &terminal_png_rust::png::encode(2, 2, &pixels.concat()).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("magick /source.png -filter point -resize 4x4! -depth 8 rgba:/out")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let expected: Vec<_> = (0..4)
        .flat_map(|y| (0..4).flat_map(move |x| pixels[y / 2 * 2 + x / 2]))
        .collect();
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        expected
    );
}

#[test]
fn filtered_resize_does_not_mix_hidden_color_into_visible_pixels() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let source: Vec<_> = (0..16)
        .flat_map(|i| {
            let alpha = [0, 1, 5, 128][(i % 4 + i / 4) % 4];
            if alpha == 0 {
                [255, 0, 255, 0]
            } else {
                [199, 101, 53, alpha]
            }
        })
        .collect();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/source.png",
        &terminal_png_rust::png::encode(4, 4, &source).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    for filter in ["triangle", "cubic", "mitchell", "lanczos2", "lanczos"] {
        for (width, height) in [(1, 1), (2, 3), (8, 8), (1, 8), (8, 1)] {
            let command = format!(
                "magick /source.png -filter {filter} -resize {width}x{height}! -depth 8 rgba:/out"
            );
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            assert!(
                output.as_chunks::<4>().0.iter().any(|p| p[3] > 0),
                "{command}"
            );
            for p in output.as_chunks::<4>().0.iter().filter(|p| p[3] > 0) {
                assert_eq!(&p[..3], &[199, 101, 53], "{command}: {p:?}");
            }
        }
    }
}
