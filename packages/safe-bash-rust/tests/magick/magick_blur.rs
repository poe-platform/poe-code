use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_blur_matches_recorded_native_pixels() {
    let fs = MemoryVfs::new();
    // ImageMagick 7.1.2-38 Q16-HDRI, RGBA8 output. This PNG is an opaque RGB row.
    let png = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 3, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 27, 224, 20, 180, 0, 0, 0, 18, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240,
        31, 12, 25, 254, 255, 7, 0, 35, 233, 5, 251, 112, 149, 157, 98, 0, 0, 0, 0, 73, 69, 78, 68,
        174, 66, 96, 130,
    ];
    for (path, bytes) in [
        ("/row.png", png.as_slice()),
        (
            "/alpha.png",
            [
                137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 3, 0, 0, 0,
                1, 8, 6, 0, 0, 0, 27, 224, 20, 180, 0, 0, 0, 17, 73, 68, 65, 84, 120, 156, 99, 248,
                207, 192, 240, 31, 8, 27, 64, 20, 0, 32, 111, 4, 125, 61, 159, 103, 48, 0, 0, 0, 0,
                73, 69, 78, 68, 174, 66, 96, 130,
            ]
            .as_slice(),
        ),
        (
            "/grid.ppm",
            b"P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  128 128 128  255 255 255\n"
                .as_slice(),
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, geometry, expected) in [
        ("row.png", "0x0.1", "ff0000ff00ff00ff0000ffff\n"), // Passing identity control.
        ("row.png", "0x1", "b13e11ff4e624eff113eb1ff\n"),
        ("row.png", "x1", "b13e11ff4e624eff113eb1ff\n"),
        ("row.png", "0x", "b13e11ff4e624eff113eb1ff\n"),
        ("row.png", "0", "b13e11ff4e624eff113eb1ff\n"),
        ("row.png", "0x0.6", "cc3101ff339933ff0131ccff\n"),
        ("row.png", "1x1", "b84700ff477147ff0047b8ff\n"),
        ("row.png", "2x1", "b13e0fff4e634eff0f3eb1ff\n"),
        ("row.png", "2x1+0", "b13e0fff4e634eff0f3eb1ff\n"),
        ("row.png", "2x1%", "b13e0fff4e634eff0f3eb1ff\n"),
        ("row.png", "2.9x1", "b13e0fff4e634eff0f3eb1ff\n"),
        ("row.png", "0.5x1", "b84700ff477147ff0047b8ff\n"),
        ("row.png", "0x0", "ff0000ff00ff00ff0000ffff\n"),
        ("row.png", "0x-1", "b13e11ff4e624eff113eb1ff\n"),
        ("row.png", "1", "b84700ff477147ff0047b8ff\n"),
        ("row.png", "2", "b13e0fff4e634eff0f3eb1ff\n"),
        ("row.png", "0x3", "90204fff6f226fff4f2090ff\n"),
        ("alpha.png", "0x1", "d92600cf9d6200805aa50030\n"),
        ("alpha.png", "1x1", "d62900dc8e71008000ff0024\n"),
        (
            "grid.ppm",
            "0x1",
            "89391aff5e6b5eff4b6bbaff573426ff717771ff95a3c6ff\n",
        ),
        (
            "grid.ppm",
            "0x0.6",
            "a92d06ff429442ff2f55d1ff3e1f15ff708570ffb8c1e0ff\n",
        ),
        (
            "grid.ppm",
            "1x1",
            "8f3d0aff577557ff3d70c2ff4d2e1aff707c70ff9eb2d2ff\n",
        ),
    ] {
        let result = shell
            .exec(&format!(
                "set -o pipefail; magick {input} -blur {geometry} -depth 8 rgba:- | xxd -p"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} {geometry}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} {geometry}");
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn magick_blur_rejects_excessive_kernels_before_writing() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_input_bytes: 1024,
        ..Default::default()
    });
    for geometry in ["1000000000x1", "0x1000000000", "4000x1"] {
        let result = shell
            .exec(&format!(
                "printf KEEP > out.ppm; magick -size 1x1 xc:red -blur {geometry} out.ppm"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{geometry}: {result:?}");
        assert!(result.stderr.contains("budget"), "{result:?}");
        assert_eq!(shell.exec("cat out.ppm").unwrap().stdout, "KEEP");
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 32768,
        ..Default::default()
    });
    let result = shell
        .exec("magick -size 32x32 xc:red -blur 500x1 out.ppm")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("work budget"), "{result:?}");
    assert_eq!(shell.exec("cat out.ppm").unwrap().stdout, "KEEP");
}
