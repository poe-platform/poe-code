use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_undithered_posterize_quantizes_selected_alpha() {
    let fs = MemoryVfs::new();
    // ImageMagick 7.1.2-38 Q16-HDRI: [100, 150, 200, 160] becomes
    // [85, 170, 170, 170] with +dither -posterize 4 -depth 8 rgba:-.
    let png = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 72, 153, 118, 98, 1,
        0, 5, 135, 2, 99, 97, 219, 212, 175, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/sample.png",
        &png,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, expected) in [
        ("-channel RGB -posterize 4", "55aaaaa0\n"),
        ("-colors 4", "55aaaaa0\n"),
        ("-channel RGB -posterize bad", "000000a0\n"),
        ("-posterize 256", "6496c8a0\n"),
        ("-posterize 4", "55aaaaaa\n"),
        ("-posterize 3", "8080ff80\n"),
        ("-channel RGBA -posterize 4", "55aaaaaa\n"),
        ("-channel A -posterize 4", "6496c8aa\n"),
        ("-channel R -posterize 4", "5596c8a0\n"),
        ("-channel RGB +channel -posterize 4", "55aaaaaa\n"),
        ("-posterize 4 -channel RGB", "55aaaaaa\n"),
        ("-alpha off -posterize 4", "55aaaaff\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!(
                    "set -o pipefail; magick sample.png +dither {options} -depth 8 rgba:- | xxd -p"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
