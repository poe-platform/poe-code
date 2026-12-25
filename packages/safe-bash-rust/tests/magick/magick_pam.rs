use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn magick_pam_rgba_matches_recorded_native_pixels_and_png_control() {
    // ImageMagick 7.1.2-38 Q16-HDRI: magick in.pam -depth 8 rgba:-.
    let pam =
        b"P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n\x64\x96\xc8\xa0";
    let png = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 72, 153, 118, 98, 1,
        0, 5, 135, 2, 99, 97, 219, 212, 175, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let mut shell = Shell::new(
        Arc::new(memory.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (path, input) in [("/in.png", png.as_slice()), ("/in.pam", pam.as_slice())] {
        run_fuse_future(write_fuse_file(
            &fs,
            path.as_bytes(),
            input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "set -o pipefail; magick {path} -depth 8 rgba:- | xxd -p"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{path}: {result:?}");
        assert_eq!(result.stdout, "6496c8a0\n", "{path}");
        assert!(result.stderr.is_empty(), "{path}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("magick identify -format '%m %w %h' in.pam")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "PAM 1 1");
}

#[test]
fn magick_pam_reads_standard_tuples_and_preserves_binary_separators() {
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let mut shell = Shell::new(
        Arc::new(memory.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (header, pixels, expected) in [
        (
            "DEPTH 1\nMAXVAL 1\nTUPLTYPE BLACKANDWHITE",
            &b"\x00\x01"[..],
            "000000ffffffffff",
        ),
        (
            "DEPTH 2\nMAXVAL 1\nTUPLTYPE BLACKANDWHITE_ALPHA",
            &b"\x00\x01\x01\x00"[..],
            "000000ffffffff00",
        ),
        (
            "DEPTH 1\nMAXVAL 255\nTUPLTYPE GRAYSCALE",
            &b"\x0a\x23"[..],
            "0a0a0aff232323ff",
        ),
        (
            "DEPTH 2\nMAXVAL 15\nTUPLTYPE GRAYSCALE_ALPHA",
            &b"\x0a\x05\x00\x0f"[..],
            "aaaaaa55000000ff",
        ),
        (
            "DEPTH 3\nMAXVAL 255\nTUPLTYPE RGB",
            &b"\x20\x0d\x0a\x23\x00\xff"[..],
            "200d0aff2300ffff",
        ),
        (
            "DEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA",
            &b"\x64\x64\x96\x96\xc8\xc8\xa0\xa0\x00\x00\xff\xff\x00\x00\xff\xff"[..],
            "6496c8a000ff00ff",
        ),
        (
            "DEPTH 4\nMAXVAL 255",
            &b"\x0a\x0d\x20\x23\xff\x00\x00\x80"[..],
            "0a0d2023ff000080",
        ),
    ] {
        let mut input =
            format!("P7\r\n# comment\r\nHEIGHT 1\r\n{header}\nWIDTH 2 # width\nENDHDR\r\n")
                .into_bytes();
        input.extend_from_slice(pixels);
        run_fuse_future(write_fuse_file(
            &fs,
            b"/in.pam",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("set -o pipefail; magick in.pam -depth 8 rgba:- | xxd -p")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{header}: {result:?}");
        assert_eq!(result.stdout.trim_end(), expected, "{header}");
        assert!(result.stderr.is_empty(), "{header}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn magick_pam_rejects_invalid_or_over_budget_inputs_without_overwriting_output() {
    let memory = MemoryVfs::new();
    let fs = memory.fuse();
    let mut shell = Shell::new(
        Arc::new(memory.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 4096,
        max_memory_bytes: 4096,
        ..Default::default()
    });
    for (header, expected) in [
        (
            "WIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nENDHDR\n",
            "Truncated PAM raster",
        ),
        (
            "WIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\n",
            "Invalid PAM header",
        ),
        (
            "WIDTH 1\nHEIGHT 1\nMAXVAL 255\nENDHDR\n",
            "Invalid PAM header",
        ),
        (
            "WIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 0\nENDHDR\n",
            "Invalid PAM header",
        ),
        (
            "WIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 65536\nENDHDR\n",
            "Invalid PAM header",
        ),
        (
            "WIDTH 1\nHEIGHT 1\nDEPTH 5\nMAXVAL 255\nENDHDR\n",
            "Unsupported PAM tuple",
        ),
        (
            "WIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n",
            "Unsupported PAM tuple",
        ),
        (
            "WIDTH 0\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nENDHDR\n",
            "invalid image dimensions",
        ),
        (
            "WIDTH 1\nWIDTH 2\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nENDHDR\n",
            "Invalid PAM header",
        ),
        (
            "WIDTH 184467440737095516160\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nENDHDR\n",
            "Invalid PAM header",
        ),
        (
            "WIDTH 1025\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nENDHDR\n",
            "image exceeds memory budget",
        ),
        (
            "WIDTH 4294967295\nHEIGHT 4294967295\nDEPTH 4\nMAXVAL 255\nENDHDR\n",
            "image exceeds memory budget",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs,
            b"/in.pam",
            format!("P7\n{header}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/out.rgba",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("magick in.pam -depth 8 out.rgba").unwrap();
        assert_eq!(result.exit_code, 1, "{header}: {result:?}");
        assert!(result.stderr.contains(expected), "{header}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/out.rgba", &Default::default())).unwrap(),
            b"keep"
        );
    }
}
