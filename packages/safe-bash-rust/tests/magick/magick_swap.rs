use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    for (path, pixel) in [
        ("/r.ppm", [255, 0, 0]),
        ("/g.ppm", [0, 255, 0]),
        ("/b.ppm", [0, 0, 255]),
    ] {
        let mut bytes = b"P6\n1 1\n255\n".to_vec();
        bytes.extend(pixel);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn impossible_swaps_fail_before_final_output() {
    // Recorded ImageMagick 7.1.2-38 Q16-HDRI P6/RGBA witnesses:
    // -swap 0,9 and -swap 0,0 exit 1, emit no bytes, and preserve out.raw.
    for spec in ["0,9", "0,0", "-4,0", "0,-3", "0.5,0"] {
        for destination in ["-", "out.raw"] {
            let (mut shell, fs) = shell();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out.raw",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let command =
                format!("magick r.ppm g.ppm b.ppm -swap {spec} -depth 8 rgba:{destination}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}");
            assert!(!result.stderr.is_empty(), "{command}");
            assert!(result.stdout.is_empty(), "{command}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.raw", &Default::default(),))
                    .unwrap(),
                b"KEEP",
                "{command}"
            );
        }
    }
}

#[test]
fn swaps_require_two_images_at_the_operation() {
    for command in [
        "magick r.ppm +swap g.ppm -depth 8 rgba:-",
        "magick r.ppm +delete +swap b.ppm -depth 8 rgba:-",
    ] {
        let (mut shell, _) = shell();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}");
        assert!(result.stdout.is_empty(), "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn valid_swaps_preserve_recorded_frame_order() {
    // Native 7.1.2-38 -swap 0,2 produces blue, green, red RGBA pixels.
    for (swap, expected) in [
        (
            "-swap 0,2",
            [0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255],
        ),
        (
            "-swap -3,-1",
            [0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255],
        ),
        ("+swap", [255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255]),
    ] {
        let (mut shell, _) = shell();
        let result = shell
            .exec(&format!("magick r.ppm g.ppm b.ppm {swap} -depth 8 rgba:-"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{swap}: {}", result.stderr);
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{swap}");
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn invalid_swap_keeps_an_earlier_successful_write() {
    let (mut shell, fs) = shell();
    let result = shell
        .exec("magick r.ppm -depth 8 -write saved.ppm g.ppm b.ppm -swap 0,9 rgba:out.raw")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.is_empty());
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/saved.ppm",
            &Default::default(),
        ))
        .unwrap(),
        b"P6\n1 1\n255\n\xff\0\0"
    );
    assert!(stat_fuse_path(&fs.fuse(), b"/out.raw", &Default::default()).is_err());
}
