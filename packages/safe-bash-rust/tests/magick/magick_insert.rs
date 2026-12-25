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
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.raw",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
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
fn insert_matches_recorded_frame_order() {
    // ImageMagick 7.1.2-38 Q16-HDRI: take the final frame, then insert into
    // the remaining list. In particular, -1 produces RBG, not RGB.
    for (insert, expected) in [
        (
            "-insert -1",
            [255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255],
        ),
        (
            "-insert 1",
            [255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255],
        ),
        (
            "-insert 2",
            [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255],
        ),
        (
            "-insert 0",
            [0, 0, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255],
        ),
        ("+insert", [0, 0, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255]),
    ] {
        let (mut shell, _) = shell();
        let result = shell
            .exec(&format!(
                "magick r.ppm g.ppm b.ppm {insert} -depth 8 rgba:-"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{insert}: {}", result.stderr);
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{insert}");
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn invalid_insert_preserves_output_and_prior_write() {
    // Recorded native 7.1.2-38 failures: 9, 3 and -2 on RGB exit 1,
    // produce no raw bytes and leave an existing destination untouched.
    for spec in ["9", "3", "-2", "-3"] {
        for destination in ["-", "out.raw"] {
            let (mut shell, fs) = shell();
            let command = format!(
                "magick r.ppm -depth 8 -write saved.ppm g.ppm b.ppm -insert {spec} rgba:{destination}"
            );
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}");
            assert!(result.stderr.contains("no such image"), "{}", result.stderr);
            assert!(result.stdout.is_empty(), "{command}");
            assert!(!result.used_typescript_bridge);
            for (path, expected) in [
                ("/out.raw", b"KEEP".as_slice()),
                ("/saved.ppm", b"P6\n1 1\n255\n\xff\0\0".as_slice()),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        path.as_bytes(),
                        &Default::default(),
                    ))
                    .unwrap(),
                    expected,
                    "{command}: {path}"
                );
            }
        }
    }
}

#[test]
fn insert_bounds_use_the_list_at_the_operation() {
    for (operations, code) in [
        ("+insert", 0),
        ("-insert 0", 0),
        ("-insert 1", 1),
        ("-insert -1", 1),
        ("+delete +insert", 1),
    ] {
        let (mut shell, _) = shell();
        let result = shell
            .exec(&format!("magick r.ppm {operations} g.ppm -depth 8 rgba:-"))
            .unwrap();
        assert_eq!(result.exit_code, code, "{operations}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        if code == 0 {
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                [255, 0, 0, 255, 0, 255, 0, 255]
            );
        } else {
            assert!(result.stdout.is_empty());
        }
    }
}
