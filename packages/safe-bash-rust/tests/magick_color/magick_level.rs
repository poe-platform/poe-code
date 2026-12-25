use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use terminal_png_rust::png;

#[test]
fn level_applies_the_selected_channels_at_each_operation() {
    // Default/RGBA and RGB results recorded with ImageMagick 7.1.2-38 Q16-HDRI.
    // Source archive SHA-256:
    // 87b7fa4c3190143d77acf1ecf0006f2ac8b492bccbab018f7189ed0cc82e1605.
    let input = png::encode(1, 1, &[100, 150, 200, 160]).unwrap();
    for (options, expected) in [
        ("-channel RGB -level 20%,80%", [82, 165, 248, 160]),
        ("-level 20%,80%", [82, 165, 248, 182]),
        ("-channel RGBA -level 20%,80%", [82, 165, 248, 182]),
        ("-channel A -level 20%,80%", [100, 150, 200, 182]),
        ("-channel G -level 20%,80%", [100, 165, 200, 160]),
        ("-channel RGB +channel -level 20%,80%", [82, 165, 248, 182]),
        (
            "-channel RGB -level 20%,80% -channel A",
            [82, 165, 248, 160],
        ),
        (
            "-channel RGB -level 20%,80% -channel A -level 20%,80%",
            [82, 165, 248, 182],
        ),
        ("-alpha off -level 20%,80%", [82, 165, 248, 255]),
        ("+level 20%,80%", [111, 141, 171, 147]),
        ("-channel RGB +level 20%,80%", [111, 141, 171, 160]),
        ("-channel A +level 20%,80%", [100, 150, 200, 147]),
        ("-alpha off +level 20%,80%", [111, 141, 171, 255]),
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
