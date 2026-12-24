use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_magick_preserves_bmp_alpha_and_keeps_zero_reserved_bytes_opaque() {
    // ImageMagick 7.1.2-38 Q16-HDRI: magick a.bmp -alpha on -depth 8 rgba:-.
    let mut bytes = vec![0; 62];
    bytes[..2].copy_from_slice(b"BM");
    for (at, value) in [(2, 62u32), (10, 54), (14, 40), (18, 2), (22, 1), (34, 8)] {
        bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
    }
    bytes[26..30].copy_from_slice(&[1, 0, 32, 0]);
    for (alpha, expected) in [
        (128, [1, 2, 3, 0, 1, 2, 3, 128]),
        (0, [1, 2, 3, 255, 1, 2, 3, 255]),
    ] {
        bytes[54..].copy_from_slice(&[3, 2, 1, 0, 3, 2, 1, alpha]);
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.bmp",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for command in [
            "magick /input.bmp -alpha on -depth 8 rgba:/output",
            "magick /input.bmp /output.png && magick /output.png -depth 8 rgba:/output",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                    .unwrap(),
                expected,
                "{command}"
            );
        }
    }
}
