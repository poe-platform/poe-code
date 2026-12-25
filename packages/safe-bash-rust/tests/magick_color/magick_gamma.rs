use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_gamma_applies_to_selected_alpha_through_shell() {
    let fs = MemoryVfs::new();
    // ImageMagick 7.1.2-38 Q16-HDRI recorded RGBA8 results for [100, 150, 200, 160].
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
        ("-gamma 2.2", "a7c8e4ce\n"),
        ("-channel RGBA -gamma 2.2", "a7c8e4ce\n"),
        ("-channel RGB -gamma 2.2", "a7c8e4a0\n"),
        ("-channel A -gamma 2.2", "6496c8ce\n"),
        ("-channel R -gamma 2.2", "a796c8a0\n"),
        ("-channel RGB +channel -gamma 2.2", "a7c8e4ce\n"),
        ("-gamma 2.2 -channel RGB", "a7c8e4ce\n"),
        ("-gamma 1", "6496c8a0\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("set -o pipefail; magick sample.png {options} -depth 8 rgba:- | xxd -p"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn magick_gamma_corrects_channel_samples_through_shell() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/sample.ppm",
        b"P3\n3 2\n255\n255 0 0   0 255 0   0 0 255\n0 0 0   128 128 128   255 255 255\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    for (gamma, expected) in [
        ("2", "ff000000ff000000ff000000b5b5b5ffffff\n"),
        ("1", "ff000000ff000000ff000000808080ffffff\n"),
        ("0.5", "ff000000ff000000ff000000404040ffffff\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!(
                    "set -o pipefail; magick sample.ppm -gamma {gamma} -depth 8 rgb:- | xxd -p"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "gamma {gamma}");
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
