use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};

#[test]
fn neighbor_selects_source_pixels_without_a_bridge() {
    for (source, target, positions) in [
        (4, 2, vec![1, 3]),
        (16, 8, vec![1, 3, 5, 7, 9, 11, 13, 15]),
        (3, 5, vec![0, 0, 1, 2, 2]),
        (5, 3, vec![0, 2, 4]),
    ] {
        let fs = MemoryVfs::new();
        let pixels = (0..source * source)
            .map(|i| [i as u8, 255 - i as u8, (i * 37 % 256) as u8])
            .collect::<Vec<_>>();
        let mut ppm = format!("P6\n{source} {source}\n255\n").into_bytes();
        ppm.extend(pixels.iter().flatten());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.ppm",
            &ppm,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            std::sync::Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        if source == 4 {
            // Preserve the RGB and alpha defaults captured before honoring flags.
            for (filter, expected) in [
                (
                    "scale=2:2",
                    [
                        3, 252, 91, 255, 5, 250, 114, 255, 10, 245, 141, 255, 12, 243, 91, 255,
                    ],
                ),
                (
                    "format=rgba,scale=2:2",
                    [
                        3, 253, 93, 255, 5, 251, 103, 255, 11, 245, 133, 255, 13, 243, 79, 255,
                    ],
                ),
            ] {
                let result = shell.exec(&format!("ffmpeg -v error -i in.ppm -an -vf '{filter}' -pix_fmt rgba -f rawvideo - > pixels")).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let actual =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default()))
                        .unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(actual, expected, "{filter}");
            }
        }
        for filter in [
            format!("scale={target}:{target}:flags=neighbor"),
            format!("scale=flags=neighbor+accurate_rnd:width={target}:height={target}"),
        ] {
            let result = shell
                .exec(&format!(
                    "ffmpeg -v error -i in.ppm -an -vf '{filter}' -pix_fmt rgb24 -f rawvideo - > pixels"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{filter}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/pixels", &Default::default()))
                    .unwrap();
            let pixels = &pixels;
            let expected = positions
                .iter()
                .flat_map(|&y| positions.iter().flat_map(move |&x| pixels[y * source + x]))
                .collect::<Vec<_>>();
            assert_eq!(actual, expected, "{source} -> {target}, {filter}");
        }
    }
}
