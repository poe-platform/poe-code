use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

#[test]
fn solarize_applies_the_selected_channels_at_each_operation() {
    // Recorded ImageMagick 7.1.2-38 Q16-HDRI results for [100, 150, 200, 160].
    // Source archive SHA-256:
    // 87b7fa4c3190143d77acf1ecf0006f2ac8b492bccbab018f7189ed0cc82e1605.
    let input = png::encode(1, 1, &[100, 150, 200, 160]).unwrap();
    for (options, expected) in [
        ("-channel RGB -solarize 50%", [100, 105, 55, 160]),
        ("-solarize 50%", [100, 105, 55, 95]),
        ("-channel RGBA -solarize 50%", [100, 105, 55, 95]),
        ("-channel A -solarize 50%", [100, 150, 200, 95]),
        ("-channel A -solarize 100%", [100, 150, 200, 160]),
        ("-channel A -solarize 0%", [100, 150, 200, 95]),
        ("-alpha off -solarize 50%", [100, 105, 55, 255]),
        (
            "-alpha off -channel RGBA -solarize 50%",
            [100, 105, 55, 255],
        ),
        ("-channel G -solarize 50%", [100, 105, 200, 160]),
        ("-channel RGB +channel -solarize 50%", [100, 105, 55, 95]),
        ("-channel RGB -solarize 50% -channel A", [100, 105, 55, 160]),
        (
            "-channel RGB -solarize 50% -channel A -solarize 50%",
            [100, 105, 55, 95],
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
