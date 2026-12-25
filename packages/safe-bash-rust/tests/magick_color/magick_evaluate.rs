use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_evaluate_multiply_uses_selected_channels() {
    let fs = MemoryVfs::new();
    // Recorded ImageMagick 7.1.2-38 Q16-HDRI regression:
    // [100, 150, 200, 160] * 0.5 => [50, 75, 100, 80].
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
        ("", "6496c8a0\n"),
        ("-evaluate Multiply 0.5", "324b6450\n"),
        ("-channel RGB -evaluate Multiply 0.5", "324b64a0\n"),
        ("-channel A -evaluate Multiply 0.5", "6496c850\n"),
        ("-channel R -evaluate Multiply 0.5", "3296c8a0\n"),
        ("-channel RGB +channel -evaluate Multiply 0.5", "324b6450\n"),
        ("-evaluate Multiply 0.5 -channel RGB", "324b6450\n"),
        ("-alpha off -evaluate Multiply 0.5", "324b64ff\n"),
        ("-evaluate multiply 1", "6496c8a0\n"),
        ("-evaluate Multiply 2", "c8ffffff\n"),
        ("-evaluate Multiply -1", "00000000\n"),
        ("-evaluate Multiply 0.333", "21324335\n"),
        ("-evaluate Multiply 2 -evaluate Multiply 0.5", "6496c8a0\n"),
        ("-evaluate Multiply 0.00499999999", "01010101\n"),
    ] {
        let result = shell
            .exec(&format!(
                "set -o pipefail; magick sample.png {options} -depth 8 rgba:- | xxd -p"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(result.stderr.is_empty(), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec(
        "set -o pipefail; magick sample.png -evaluate Multiply 0.005 -depth 16 -endian MSB rgba:- | xxd -p"
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "008100c1010100ce\n");
    assert!(result.stderr.is_empty());
    assert!(!result.used_typescript_bridge);
    for options in [
        "-evaluate",
        "-evaluate Multiply",
        "-evaluate Multiply invalid",
        "-evaluate Multiply NaN",
        "-evaluate Multiply inf",
        "-evaluate Unsupported 0.5",
    ] {
        let result = shell
            .exec(&format!("magick sample.png {options} rgba:-"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert!(result.stderr.contains("-evaluate"), "{options}: {result:?}");
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 32,
        ..Default::default()
    });
    let error = shell
        .exec("magick sample.png -evaluate Multiply 0.5 rgba:-")
        .unwrap_err();
    assert!(error.contains("maxInputBytes (32)"), "{error}");
}

#[test]
fn magick_evaluate_multiply_bounds_quantum_storage() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 4096,
        ..Default::default()
    });
    let control = shell.exec("magick -size 20x20 xc:red rgba:/out").unwrap();
    assert_eq!(control.exit_code, 0, "{control:?}");
    let before = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
    let result = shell
        .exec("magick -size 20x20 xc:red -evaluate Multiply 0.5 rgba:/out")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("memory budget"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
        before
    );
}
