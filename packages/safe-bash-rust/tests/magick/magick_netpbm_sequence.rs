use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(format: &str) -> (Shell, MemoryVfs, Vec<Vec<u8>>) {
    // ImageMagick 7.1.2-36 Q16-HDRI, -depth 8: three complete records,
    // in input order. PPM/PBM use red, green, blue; PGM uses gray samples
    // to test sequence storage independently of RGB-to-gray conversion.
    let (header, pixels, samples) = match format {
        "ppm" => (
            b"P6\n1 1\n255\n".as_slice(),
            [[255, 0, 0], [0, 255, 0], [0, 0, 255]],
            vec![vec![255, 0, 0], vec![0, 255, 0], vec![0, 0, 255]],
        ),
        "pgm" => (
            b"P5\n1 1\n255\n".as_slice(),
            [[0; 3], [255; 3], [128; 3]],
            vec![vec![0], vec![255], vec![128]],
        ),
        "pbm" => (
            b"P4\n1 1\n".as_slice(),
            [[255, 0, 0], [0, 255, 0], [0, 0, 255]],
            vec![vec![128], vec![0], vec![128]],
        ),
        _ => unreachable!(),
    };
    let fs = MemoryVfs::new();
    for (index, pixel) in pixels.into_iter().enumerate() {
        let mut bytes = b"P6\n1 1\n255\n".to_vec();
        bytes.extend(pixel);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{index}.ppm").as_bytes(),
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
    let records = samples
        .into_iter()
        .map(|sample| [header, &sample].concat())
        .collect();
    (shell, fs, records)
}

#[test]
fn joined_netpbm_keeps_recorded_frames_on_stdout_files_and_write() {
    for format in ["ppm", "pgm", "pbm"] {
        for output in [
            format!("{format}:-"),
            format!("out.{format}"),
            format!("-adjoin {format}:out"),
            format!("-write {format}:out null:"),
            format!("+adjoin -adjoin -write {format}:out null:"),
        ] {
            let (mut shell, fs, records) = shell(format);
            let result = shell
                .exec(&format!("magick 0.ppm 1.ppm 2.ppm -depth 8 {output}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{output}: {}", result.stderr);
            assert!(result.stderr.is_empty());
            assert!(!result.used_typescript_bridge);
            let actual = if output.ends_with(":-") {
                stream_string_to_bytes(&result.stdout)
            } else {
                assert!(result.stdout.is_empty());
                let path = if output.starts_with("out.") {
                    format!("/out.{format}")
                } else {
                    "/out".into()
                };
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    path.as_bytes(),
                    &Default::default(),
                ))
                .unwrap()
            };
            assert_eq!(actual, records.concat(), "{output}");
        }
    }
}

#[test]
fn joined_netpbm_keeps_frames_from_an_animated_input() {
    for format in ["ppm", "pgm", "pbm"] {
        let (mut shell, _, records) = shell(format);
        let setup = shell.exec("magick 0.ppm 1.ppm 2.ppm in.gif").unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let result = shell
            .exec(&format!("magick in.gif -depth 8 {format}:-"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            records.concat(),
            "{format}"
        );
    }
}

#[test]
fn split_netpbm_still_writes_individual_records() {
    for format in ["ppm", "pgm", "pbm"] {
        for output in [
            format!("+adjoin {format}:out"),
            format!("{format}:out-%d"),
            format!("+adjoin -write {format}:out null:"),
        ] {
            let (mut shell, fs, records) = shell(format);
            let result = shell
                .exec(&format!("magick 0.ppm 1.ppm 2.ppm -depth 8 {output}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{output}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            for (index, expected) in records.iter().enumerate() {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        format!("/out-{index}").as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    *expected,
                    "{output}"
                );
            }
            assert!(stat_fuse_path(&fs.fuse(), b"/out", &Default::default()).is_err());
        }
    }
}

#[test]
fn netpbm_write_keeps_its_sequence_when_a_later_operation_fails() {
    let (mut shell, fs, records) = shell("ppm");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.ppm",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("magick 0.ppm 1.ppm 2.ppm -depth 8 -write saved.ppm -swap 0,9 out.ppm")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stdout.is_empty());
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/saved.ppm",
            &Default::default()
        ))
        .unwrap(),
        records.concat()
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap(),
        b"KEEP"
    );
}

#[test]
fn netpbm_limits_and_cancellation_preserve_existing_output() {
    for format in ["ppm", "pgm", "pbm"] {
        for failure in ["output", "memory", "cancel"] {
            let (mut shell, fs, records) = shell(format);
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let mut limits = ShellLimits::default();
            match failure {
                "output" => limits.max_output_bytes = records.concat().len() - 1,
                "memory" => limits.max_input_bytes = 64,
                _ => {}
            }
            shell.set_limits(limits);
            let token = CancellationToken::new();
            if failure == "cancel" {
                token.cancel();
            }
            let result = shell.exec_cancellable(
                &format!("magick 0.ppm 1.ppm 2.ppm -depth 8 {format}:out"),
                Default::default(),
                token,
            );
            match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{format}: {failure}");
                    assert!(result.stdout.is_empty());
                    assert!(!result.used_typescript_bridge);
                }
                Err(error) => assert!(
                    error.contains("limit") || error.contains("cancel"),
                    "{format}: {failure}: {error}"
                ),
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"KEEP",
                "{format}: {failure}"
            );
        }
    }
}
