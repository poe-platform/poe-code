use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_sample_selects_source_pixels_through_shell() {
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
    for (geometry, expected) in [
        ("2x1!", "ff00000000ff\n"),
        ("1x1!", "00ff00\n"),
        ("3x1!", "ff000000ff000000ff\n"),
        ("2x2!", "ff00000000ff000000ffffff\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!(
                    "set -o pipefail; magick sample.ppm -sample {geometry} -depth 8 rgb:- | xxd -p"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "sample {geometry}");
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn magick_sample_maps_both_axes_when_shrinking_and_enlarging() {
    for (source, target, expected) in [
        (2, 1, vec![0]),
        (3, 2, vec![0, 2]),
        (4, 2, vec![0, 2]),
        (5, 2, vec![1, 3]),
        (6, 2, vec![1, 4]),
        (7, 3, vec![1, 3, 5]),
        (3, 5, vec![0, 0, 1, 2, 2]),
        (2, 4, vec![0, 0, 1, 1]),
    ] {
        for vertical in [false, true] {
            let fs = Arc::new(MemoryVfs::new());
            let (width, height) = if vertical { (1, source) } else { (source, 1) };
            let pixels = (0..source).map(|i| format!("{i} 0 0 ")).collect::<String>();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.ppm",
                format!("P3\n{width} {height}\n255\n{pixels}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
            let geometry = if vertical {
                format!("1x{target}!")
            } else {
                format!("{target}x1!")
            };
            let result = shell
                .exec(&format!(
                    "magick /input.ppm -sample {geometry} -depth 8 rgb:/output.rgb"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let expected: Vec<u8> = expected.iter().flat_map(|&i| [i, 0, 0]).collect();
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/output.rgb",
                    &Default::default()
                ))
                .unwrap(),
                expected,
                "{width}x{height} -> {geometry}"
            );
        }
    }
}

#[test]
fn sample_selects_source_pixels_at_region_midpoints_with_lower_ties() {
    for (options, format, expected) in [
        ("-sample 2x1!", "rgb", "ff00000000ff\n"),
        ("-sample 1x2!", "rgb", "00ff00808080\n"),
        ("-sample 50%", "rgb", "ff00000000ff\n"),
        (
            "-sample 3x2!",
            "rgb",
            "ff000000ff000000ff000000808080ffffff\n",
        ),
        (
            "-sample 4x3!",
            "rgb",
            concat!(
                "ff000000ff0000ff000000ffff000000ff0000ff000000ff000000808080\n",
                "808080ffffff\n"
            ),
        ),
        (
            "-transparent red -sample 2x1!",
            "rgba",
            "ff0000000000ffff\n",
        ),
        ("-sample 12x8! -sample 2x1!", "rgb", "ff00000000ff\n"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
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
        let result = shell
            .exec_with_options(
                &format!(
                    "set -o pipefail; magick sample.ppm {options} -depth 8 {format}:- | xxd -p"
                ),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}
