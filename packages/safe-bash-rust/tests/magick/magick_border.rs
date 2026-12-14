use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use terminal_png_rust::png;

#[test]
fn border_composites_source_pixels_and_preserves_input() {
    // Recorded ImageMagick 7.1.2-32 Q16-HDRI results, including opaque controls.
    let cases = [
        (
            [255, 0, 0, 128],
            "blue",
            [0, 0, 255, 255],
            [128, 0, 127, 255],
        ),
        (
            [80, 80, 80, 64],
            "green",
            [0, 128, 0, 255],
            [20, 116, 20, 255],
        ),
        (
            [255, 0, 0, 128],
            "green",
            [0, 128, 0, 255],
            [128, 64, 0, 255],
        ),
        (
            [80, 80, 80, 64],
            "blue",
            [0, 0, 255, 255],
            [20, 20, 211, 255],
        ),
        ([255, 0, 0, 128], "none", [0, 0, 0, 0], [255, 0, 0, 128]),
        ([80, 80, 80, 64], "none", [0, 0, 0, 0], [80, 80, 80, 64]),
        (
            [255, 0, 0, 255],
            "green",
            [0, 128, 0, 255],
            [255, 0, 0, 255],
        ),
        (
            [80, 80, 80, 255],
            "blue",
            [0, 0, 255, 255],
            [80, 80, 80, 255],
        ),
        ([255, 0, 0, 255], "none", [0, 0, 0, 0], [255, 0, 0, 255]),
        ([80, 80, 80, 255], "none", [0, 0, 0, 0], [80, 80, 80, 255]),
        ([255, 0, 0, 0], "green", [0, 128, 0, 255], [0, 128, 0, 255]),
    ];
    let (mut shell, memory) = Shell::with_memory_fs();
    let fs = memory.fuse();
    for (source, color, border, center) in cases {
        let input = png::encode(1, 1, &source).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/input.png",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let command = format!("magick /input.png -bordercolor {color} -border 1 /output.png");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        let bytes =
            run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default())).unwrap();
        let image = png::decode(&bytes, 4096).unwrap();
        assert_eq!((image.width, image.height), (3, 3));
        let mut expected = vec![border; 9];
        expected[4] = center;
        assert_eq!(image.pixels, expected, "{command}, source {source:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/input.png", &Default::default())).unwrap(),
            input
        );
        assert_eq!(shell.exec("rm /output.png").unwrap().exit_code, 0);
        assert!(run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default())).is_err());
    }
}

#[test]
fn border_honors_selected_compose_mode() {
    let (mut shell, memory) = Shell::with_memory_fs();
    let fs = memory.fuse();
    let source = [255, 0, 0, 128];
    run_fuse_future(write_fuse_file(
        &fs,
        b"/input.png",
        &png::encode(1, 1, &source).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    for (mode, center) in [
        ("Over", [128, 64, 0, 255]),
        ("SrcOver", [128, 64, 0, 255]),
        ("Copy", source),
        ("Src", source),
        ("Dst", [0, 128, 0, 255]),
        ("Clear", [0, 0, 0, 0]),
        ("Multiply", [0, 64, 0, 255]),
    ] {
        let command =
            format!("magick /input.png -bordercolor green -compose {mode} -border 1 /output.png");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        let bytes =
            run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default())).unwrap();
        let image = png::decode(&bytes, 4096).unwrap();
        let mut expected = vec![[0, 128, 0, 255]; 9];
        expected[4] = center;
        assert_eq!(image.pixels, expected, "{command}");
    }
}

#[test]
fn border_captures_compose_setting_for_each_operation() {
    let (mut shell, memory) = Shell::with_memory_fs();
    let fs = memory.fuse();
    let source = [255, 0, 0, 128];
    run_fuse_future(write_fuse_file(
        &fs,
        b"/input.png",
        &png::encode(1, 1, &source).unwrap(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("magick /input.png -bordercolor green -compose Copy -border 1 -compose Over -bordercolor blue -border 1 /output.png").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default())).unwrap();
    let image = png::decode(&bytes, 4096).unwrap();
    assert_eq!((image.width, image.height), (5, 5));
    assert_eq!(image.pixels[0], [0, 0, 255, 255]);
    assert_eq!(image.pixels[6], [0, 128, 0, 255]);
    assert_eq!(image.pixels[12], [128, 0, 127, 255]);
    let result = shell
        .exec("magick /input.png -bordercolor green -compose Copy +compose -border 0 /output.png")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(&fs, b"/output.png", &Default::default())).unwrap();
    let image = png::decode(&bytes, 4096).unwrap();
    assert_eq!((image.width, image.height), (1, 1));
    assert_eq!(image.pixels, [[128, 64, 0, 255]]);
}

#[test]
fn border_preserves_rgb_input_on_mounted_and_overlay_filesystems() {
    use safe_bash_rust::vfs::{
        fuse::FuseFileSystem,
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };
    use safe_bash_rust::{BackendMode, MemoryVfs, ShellOptions};
    use std::sync::Arc;

    // Recorded RGB PNG from the native comparison; pixel [50, 100, 150].
    let input = include_bytes!("../fixtures/magick-border-rgb.png");
    assert_eq!(input[25], 2);
    for overlay in [false, true] {
        let lower = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &lower.fuse(),
            b"/input.png",
            input,
            &Default::default(),
        ))
        .unwrap();
        let fs: Arc<dyn FuseFileSystem> = if overlay {
            Arc::new(
                OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse()))
                    .unwrap(),
            )
        } else {
            Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: Arc::new(lower.fuse()),
                    read_only: false,
                }])
                .unwrap(),
            )
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("magick /input.png -bordercolor none -border 1 /output.png")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/output.png",
            &Default::default(),
        ))
        .unwrap();
        let image = png::decode(&bytes, 4096).unwrap();
        assert_eq!((image.width, image.height), (3, 3));
        let mut expected = vec![[0; 4]; 9];
        expected[4] = [50, 100, 150, 255];
        assert_eq!(image.pixels, expected);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.png",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        assert_eq!(shell.exec("rm /output.png").unwrap().exit_code, 0);
        assert!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/output.png",
                &Default::default()
            ))
            .is_err()
        );
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
