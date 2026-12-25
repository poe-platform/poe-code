use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> (Shell, MemoryVfs, Vec<Vec<u8>>) {
    let fs = MemoryVfs::new();
    let colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    for (name, pixel) in ["r", "g", "b"].into_iter().zip(colors) {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}.ppm").as_bytes(),
            &[b"P6\n1 1\n255\n".as_slice(), &pixel].concat(),
            &Default::default(),
        ))
        .unwrap();
    }
    // Recorded from ImageMagick 7.1.2-36 Q16-HDRI, -depth 8.
    // Uncompressed, top-left origin, 24-bit BGR; each is a complete TGA.
    let header = [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 24, 32];
    let records = [[0, 0, 255], [0, 255, 0], [255, 0, 0]]
        .map(|pixel| [header.as_slice(), &pixel].concat())
        .to_vec();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs, records)
}

#[test]
fn tga_sequence_splits_files_and_concatenates_stdout_records() {
    for output in [
        "tga:out.tga",
        "out.tga",
        "+adjoin tga:out.tga",
        "-adjoin tga:out.tga",
        "tga:out-%d.tga",
        "-write tga:out.tga null:",
        "+adjoin -write tga:out.tga null:",
        "tga:-",
        "+adjoin tga:-",
    ] {
        let (mut shell, fs, records) = shell();
        let result = shell
            .exec(&format!("magick r.ppm g.ppm b.ppm -depth 8 {output}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{output}: {}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        if output.ends_with(":-") {
            assert_eq!(stream_string_to_bytes(&result.stdout), records.concat());
            assert!(stat_fuse_path(&fs.fuse(), b"/--0", &Default::default()).is_err());
        } else {
            assert!(result.stdout.is_empty());
            for (index, expected) in records.iter().enumerate() {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        format!("/out-{index}.tga").as_bytes(),
                        &Default::default(),
                    ))
                    .unwrap(),
                    *expected,
                    "{output}"
                );
            }
            assert!(stat_fuse_path(&fs.fuse(), b"/out.tga", &Default::default()).is_err());
        }
    }
}

#[test]
fn tga_single_image_preserves_dimensions_channels_and_row_order() {
    let (mut shell, fs, _) = shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/grid.ppm",
        &[
            b"P6\n2 2\n255\n".as_slice(),
            &[255, 0, 0, 0, 255, 0, 0, 0, 255, 240, 128, 16],
        ]
        .concat(),
        &Default::default(),
    ))
    .unwrap();
    // Recorded independently, including the top-left origin descriptor.
    let expected = [
        0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 32, 0, 0, 255, 0, 255, 0, 255, 0, 0,
        16, 128, 240,
    ];
    for command in ["magick", "convert", "magick convert"] {
        let result = shell
            .exec(&format!("{command} grid.ppm -depth 8 TGA:out.bin"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.bin", &Default::default())).unwrap(),
            expected
        );
    }
}

#[test]
fn tga_splits_frames_from_an_animated_input() {
    let (mut shell, fs, records) = shell();
    assert_eq!(
        shell
            .exec("magick r.ppm g.ppm b.ppm in.gif")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec("magick in.gif -depth 8 out.tga").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    for (index, expected) in records.iter().enumerate() {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/out-{index}.tga").as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            *expected
        );
    }
    let result = shell.exec("magick in.gif -depth 8 tga:-").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert_eq!(stream_string_to_bytes(&result.stdout), records.concat());
}

#[test]
fn tga_encoding_failure_preserves_all_split_destinations() {
    let (mut shell, fs, _) = shell();
    for path in [b"/out-0.tga", b"/out-1.tga"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell
        .exec("magick r.ppm -size 65536x1 xc:blue out.tga")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("TGA dimensions"),
        "{}",
        result.stderr
    );
    for path in [b"/out-0.tga", b"/out-1.tga"] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn tga_limits_and_cancellation_preserve_existing_output() {
    for failure in ["output", "memory", "cancel", "dimensions", "alpha"] {
        let (mut shell, fs, _) = shell();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.tga",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let mut limits = ShellLimits::default();
        match failure {
            "output" => limits.max_output_bytes = 20,
            "memory" => limits.max_input_bytes = 16,
            _ => {}
        }
        shell.set_limits(limits);
        let token = CancellationToken::new();
        if failure == "cancel" {
            token.cancel();
        }
        let command = match failure {
            "dimensions" => "magick -size 65536x1 xc:red out.tga",
            "alpha" => "magick xc:none out.tga",
            _ => "magick r.ppm -depth 8 out.tga",
        };
        match shell.exec_cancellable(command, Default::default(), token) {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{failure}");
                assert!(result.stdout.is_empty());
                assert!(!result.used_typescript_bridge);
            }
            Err(error) => assert!(
                error.contains("limit") || error.contains("cancel"),
                "{failure}: {error}"
            ),
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.tga", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn tga_write_survives_a_later_operation_failure() {
    let (mut shell, fs, records) = shell();
    let result = shell
        .exec("magick r.ppm g.ppm b.ppm -depth 8 -write saved.tga -swap 0,9 out.tga")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    for (index, expected) in records.iter().enumerate() {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/saved-{index}.tga").as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            *expected
        );
        assert!(
            stat_fuse_path(
                &fs.fuse(),
                format!("/out-{index}.tga").as_bytes(),
                &Default::default()
            )
            .is_err()
        );
    }
}
