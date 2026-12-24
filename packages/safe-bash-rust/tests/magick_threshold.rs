use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn threshold_uses_encoded_rgb_intensity() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.ppm",
        b"P3\n1 1\n255\n210 111 7\n",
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
    let result = shell
        .exec_with_options(
            "set -o pipefail; magick in.ppm -threshold 50% -depth 8 rgba:- | xxd -p",
            ExecOptions::default(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "000000ff\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn threshold_boundaries_match_imagemagick() {
    // ImageMagick keeps equality black and compares unrounded intensities.
    for (input, threshold, expected) in [
        ("xc:black", "0%", "000000ff\n"),
        ("xc:white", "100%", "000000ff\n"),
        ("xc:#7f7f7f", "50%", "000000ff\n"),
        ("xc:#808080", "50%", "ffffffff\n"),
        ("xc:#817f80", "50%", "000000ff\n"),
        ("xc:#7f8080", "50%", "ffffffff\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!(
                    "set -o pipefail; magick {input} -threshold {threshold} -depth 8 rgba:- | xxd -p"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} {threshold}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} {threshold}");
        assert_eq!(result.stderr, "", "{input} {threshold}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn threshold_synchronizes_active_alpha_with_rgb_intensity() {
    // ImageMagick 7 Q16-HDRI references are also recorded in the command's
    // threshold.test.ts: alpha follows RGB intensity, regardless of opacity.
    for (input, expected) in [
        ("xc:#00254a", "000000ff\n"),
        ("xc:#00254a -alpha set", "00000000\n"),
        ("xc:#00254a80", "00000000\n"),
        ("xc:#6496c800", "ffffffff\n"),
        ("xc:#00254a80 -alpha off", "000000ff\n"),
        ("-size 1x2 gradient:black-white", "000000ffffffffff\n"),
        ("-size 1x2 gradient:black-transparent", "0000000000000000\n"),
        ("pattern:checkerboard", "000000ff\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("set -o pipefail; magick {input} -threshold 45% -depth 8 rgba:- | xxd -p"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge);
    }
}
