use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

#[test]
fn sigmoidal_contrast_applies_the_selected_channels_at_each_operation() {
    // ImageMagick 7.1.2-38 Q16-HDRI records [95, 154, 208, 165] for
    // default/RGBA and [95, 154, 208, 160] for RGB from [100, 150, 200, 160].
    // Source archive SHA-256:
    // 87b7fa4c3190143d77acf1ecf0006f2ac8b492bccbab018f7189ed0cc82e1605.
    let input = png::encode(1, 1, &[100, 150, 200, 160]).unwrap();
    for (options, expected) in [
        (
            "-channel RGB -sigmoidal-contrast 3x50%",
            [95, 154, 208, 160],
        ),
        ("-sigmoidal-contrast 3x50%", [95, 154, 208, 165]),
        (
            "-channel RGBA -sigmoidal-contrast 3x50%",
            [95, 154, 208, 165],
        ),
        ("-channel A -sigmoidal-contrast 3x50%", [100, 150, 200, 165]),
        ("-channel G -sigmoidal-contrast 3x50%", [100, 154, 200, 160]),
        ("-alpha off -sigmoidal-contrast 3x50%", [95, 154, 208, 255]),
        (
            "-channel RGB +channel -sigmoidal-contrast 3x50%",
            [95, 154, 208, 165],
        ),
        (
            "-channel RGB -sigmoidal-contrast 3x50% -channel A",
            [95, 154, 208, 160],
        ),
        (
            "-channel RGB -sigmoidal-contrast 3x50% -channel A -sigmoidal-contrast 3x50%",
            [95, 154, 208, 165],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.png",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("magick /in.png {options} -depth 8 rgba:/out.rgba"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert!(result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let pixels = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out.rgba",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(pixels, expected, "{options}");
    }
}
