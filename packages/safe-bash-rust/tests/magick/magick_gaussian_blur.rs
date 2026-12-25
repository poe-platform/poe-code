use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_gaussian_blur_matches_recorded_native_pixels() {
    let fs = MemoryVfs::new();
    // ImageMagick 7.1.2-38 Q16-HDRI recorded RGBA8 output for this RGB PNG.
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
            b"P3\n3 2\n255\n255 0 0 0 255 0 0 0 255\n0 0 0 128 128 128 255 255 255\n".as_slice(),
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
        ("row.png", "0x1", "b23e0fff4d664dff0f3eb2ff\n"),
        ("row.png", "0x0.6", "d42a01ff2ba92bff012ad4ff\n"),
        ("row.png", "1x1", "b94600ff467346ff0046b9ff\n"),
        ("row.png", "2x1", "b33e0eff4c674cff0e3eb3ff\n"),
        ("row.png", "2.9x1", "b33e0eff4c674cff0e3eb3ff\n"),
        ("row.png", "0.5x1", "b94600ff467346ff0046b9ff\n"),
        ("row.png", "0x0", "ff0000ff00ff00ff0000ffff\n"),
        ("row.png", "0x-1", "b23e0fff4d664dff0f3eb2ff\n"),
        ("row.png", "1", "b94600ff467346ff0046b9ff\n"),
        ("row.png", "0x3", "90204eff6f226fff4e2090ff\n"),
        ("alpha.png", "0x1", "d92600d19966008053ac002e\n"),
        ("alpha.png", "1x1", "d62900dc8c73008000ff0023\n"),
        (
            "grid.ppm",
            "0x1",
            "8b3918ff5c6e5cff496abcff563325ff707870ff97a5c8ff\n",
        ),
        (
            "grid.ppm",
            "1x1",
            "903c0aff567756ff3c6fc3ff4c2d19ff707c70ffa0b3d3ff\n",
        ),
        (
            "grid.ppm",
            "100x1.7",
            "7d3b39ff6d566dff6365a7ff69403fff746674ff8384adff\n",
        ),
    ] {
        let result = shell
            .exec(&format!(
                "set -o pipefail; magick {input} -gaussian-blur {geometry} -depth 8 rgba:- | xxd -p"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input} {geometry}: {result:?}");
        assert_eq!(result.stdout, expected, "{input} {geometry}");
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn magick_gaussian_blur_rejects_excessive_kernels_before_writing() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_input_bytes: 1024,
        ..Default::default()
    });
    for geometry in ["1000000000x1", "0x1000000000", "4000x1"] {
        let result = shell
            .exec(&format!(
                "printf KEEP > out.ppm; magick -size 1x1 xc:red -gaussian-blur {geometry} out.ppm"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{geometry}: {result:?}");
        assert!(result.stderr.contains("budget"), "{result:?}");
        assert_eq!(shell.exec("cat out.ppm").unwrap().stdout, "KEEP");
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 65536,
        ..Default::default()
    });
    let result = shell
        .exec("magick -size 32x32 xc:red -gaussian-blur 500x1 out.ppm")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("work budget"), "{result:?}");
    assert_eq!(shell.exec("cat out.ppm").unwrap().stdout, "KEEP");
    for geometry in ["NaNx1", "0xinf", "1xNaN"] {
        let result = shell
            .exec(&format!(
                "magick -size 1x1 xc:red -gaussian-blur {geometry} out.ppm"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{geometry}: {result:?}");
        assert!(
            result.stderr.contains("invalid blur geometry"),
            "{result:?}"
        );
        assert_eq!(shell.exec("cat out.ppm").unwrap().stdout, "KEEP");
    }
}
