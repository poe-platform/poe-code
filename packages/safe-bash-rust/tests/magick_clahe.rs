use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// ImageMagick Q16-HDRI and the TypeScript clahe-palette regression fixtures.
#[test]
fn clahe_palette_pipeline_retains_quantum_samples() {
    for kind in ["PaletteAlpha", "TrueColorAlpha"] {
        for (options, expected) in [
            (
                "-depth 16 -endian MSB rgba:/out",
                "9bca6e503a166060b2b5ffffffffa0a0cfd3ad0de07deaea",
            ),
            ("-cycle -1 -depth 8 rgba:/out", "cface0ff9b6e3affb2ffffff"),
            ("-cycle 0 -depth 8 rgba:/out", "9b6e3affb2ffffffcface0ff"),
            ("-depth 8 rgba:/out", "9b6e3a60b2ffffa0cface0ea"),
            ("-cycle 1 -depth 8 rgba:/out", "b2ffffffcface0ff9b6e3aff"),
            (
                "-cycle 1 -depth 16 -endian MSB rgba:/out",
                "b2b5ffffffffffffcfd3ad0de07dffff9bca6e503a16ffff",
            ),
            (
                "-cycle 1 -cycle 1 -cycle 1 -cycle 1 -depth 16 -endian MSB rgba:/out",
                "b2b5ffffffffffffcfd3ad0de07dffff9bca6e503a16ffff",
            ),
        ] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out",
                b"KEEP",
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
            let result = shell.exec(&format!("magick 'xc:#80562360' 'xc:#40a0a0a0' 'xc:#9070a0ea' +append -type {kind} -clahe 2x2+16+2 {options}")).unwrap();
            assert_eq!(result.exit_code, 0, "{kind} {options}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let actual: String =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                    .unwrap()
                    .iter()
                    .map(|v| format!("{v:02x}"))
                    .collect();
            assert_eq!(actual, expected, "{kind} {options}");
        }
    }
}

#[test]
fn clahe_info_retains_over_range_samples_across_cycles() {
    for kind in ["PaletteAlpha", "TrueColorAlpha"] {
        for (cycles, format, expected) in [
            ("", "%r", "DirectClass sRGB Alpha"),
            (
                "-cycle 1",
                "%[fx:r],%[fx:g],%[fx:b]",
                "0.698077,1.06347,1.06037",
            ),
            (
                "-cycle 1 -cycle 1 -cycle 1 -cycle 1",
                "%[fx:r],%[fx:g],%[fx:b]",
                "0.698077,1.06347,1.06037",
            ),
        ] {
            let fs = Arc::new(MemoryVfs::new());
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell.exec(&format!("magick 'xc:#80562360' 'xc:#40a0a0a0' 'xc:#9070a0ea' +append -type {kind} -clahe 2x2+16+2 {cycles} -format '{format}' info:/out")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                expected.as_bytes()
            );
        }
    }
}

#[test]
fn failing_quantum_operations_preserve_existing_output() {
    for options in [
        "-clahe nonsense",
        "-clahe 2x2+16+2 -unsupported",
        "-clahe 999999999999x999999999999!",
        "-clahe 2x2+0.5+2",
        "-clahe 2x2+16+2 -cycle 1.5",
        "-clahe 2x2+16+2 -cycle",
        "-type unsupported",
        "-clahe 2x2+16+2 -negate",
        "-clahe 2x2+16+2 -append",
        "-clahe 2x2+16+2 -format '%[fx:unsupported]'",
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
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
        let output = if options.contains("-format") {
            "info:/out"
        } else {
            "rgba:/out"
        };
        let result = shell
            .exec(&format!("magick xc:red {options} {output}"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{options}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP",
            "{options}"
        );
    }
}

#[test]
fn clahe_interpolates_tiles_and_handles_clip_one() {
    for (geometry, expected) in [
        (
            "2x2+16+2",
            "000041d882dcffff8393bbe0ffffffff9f73e0d0ffffffffcf18ffff64aaffffdbdd347b61f0ffffffffc224f868ffff03855a0aa055ffff2a987b4ec082ffffaa39f07b496fffffcedfffff5e9dffffdff02a226b7dffff000043bf8354ffff",
        ),
        (
            "50x50%+16+2",
            "000041d882dcffff8393bbe0ffffffff9f73e0d0ffffffffcf18ffff64aaffffdbdd347b61f0ffffffffc224f868ffff03855a0aa055ffff2a987b4ec082ffffaa39f07b496fffffcedfffff5e9dffffdff02a226b7dffff000043bf8354ffff",
        ),
        (
            "2x2+16+1",
            "000947478e8dffff2f357676bdbcffff5e63a5a5ecebffff8d8fd4d31b15ffffbcbe02d64a48ffffebef32207977ffff1a216161a8a7ffff494e9090d7d6ffff787abfbf05feffffa7aaeeed3531ffffd6d81d026462ffff05104c4c9392ffff",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.ppm", b"P3 4 3 255 0 71 142 47 118 189 94 165 236 141 212 27 188 3 74 235 50 121 26 97 168 73 144 215 120 191 6 167 238 53 214 29 100 5 76 147", &Default::default())).unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "magick /in.ppm -clahe '{geometry}' -depth 16 -endian MSB rgba:/out"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let actual: String =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                .unwrap()
                .iter()
                .map(|v| format!("{v:02x}"))
                .collect();
        assert_eq!(actual, expected, "{geometry}");
    }
}

#[test]
fn clahe_rejects_working_samples_exceeding_the_image_budget() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out",
        b"KEEP",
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
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec("magick -size 20x20 xc:red -clahe 2x2+16+2 rgba:/out")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("memory budget"), "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn raw_output_keeps_split_scene_destinations() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("magick xc:red xc:blue +adjoin -depth 8 rgba:/out.rgba")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out-0.rgba",
            &Default::default()
        ))
        .unwrap(),
        [255, 0, 0, 255]
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out-1.rgba",
            &Default::default()
        ))
        .unwrap(),
        [0, 0, 255, 255]
    );
}

#[test]
fn append_preserves_transparent_pixels_and_background_padding() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("magick -size 4x2 gradient:red-blue /in.png && magick xc:none /in.png -background '#12345670' -gravity center -append -depth 8 rgba:/out").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    // Q16-HDRI: the transparent source replaces its pixel; padding uses background.
    let expected = [
        [18, 52, 86, 112],
        [0, 0, 0, 0],
        [18, 52, 86, 112],
        [18, 52, 86, 112],
        [255, 0, 0, 255],
        [255, 0, 0, 255],
        [255, 0, 0, 255],
        [255, 0, 0, 255],
        [0, 0, 255, 255],
        [0, 0, 255, 255],
        [0, 0, 255, 255],
        [0, 0, 255, 255],
    ]
    .concat();
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        expected
    );
}
