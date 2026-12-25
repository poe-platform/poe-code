use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn assert_fold(locale: &str, options: &str, input: &[u8], expected: &[u8]) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            env: [("LC_ALL".into(), locale.into())].into(),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!("fold {options} /input >/output"))
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert!(!result.used_typescript_bridge);
    let actual =
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/output", &Default::default())).unwrap();
    // Compare every byte, but keep a failure from dumping a 256 KiB fixture.
    assert!(
        actual == expected,
        "{locale} {options}: first difference {:?}, lengths {} / {}",
        actual.iter().zip(expected).position(|(a, b)| a != b),
        actual.len(),
        expected.len()
    );
}

#[test]
fn fold_spaces_matches_recorded_gnu_9_10_buffer_boundary() {
    // GNU 9.10 and the public TS profile flush a 256 KiB line buffer.
    // GNU 9.7 instead retains the early blank at width 262144; widths
    // 8192 and 262143 agree across versions. No reference executable is needed.
    for width in [8191, 8192, 8193, 262143, 262144, 262145] {
        for ending in ["", "\n"] {
            let input = format!("x {}{ending}", "a".repeat(width));
            for locale in ["C", "C.UTF-8"] {
                for mode in ["", "-b", "-c"] {
                    for spaces in [false, true] {
                        let expected = if spaces && width < 262144 {
                            format!("x \n{}{ending}", "a".repeat(width))
                        } else {
                            format!("x {}\naa{ending}", "a".repeat(width - 2))
                        };
                        assert_fold(
                            locale,
                            &format!("{mode} {} -w{width}", if spaces { "-s" } else { "" }),
                            input.as_bytes(),
                            expected.as_bytes(),
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn fold_buffer_flush_preserves_scalars_columns_and_output_order() {
    // Existing public profile fixture: the combining scalar crosses the byte
    // boundary; flushing forgets the space without resetting column or adding LF.
    let prefix = format!("ok\nx \r{}", "\u{301}".repeat(131071));
    assert_fold(
        "C.UTF-8",
        "-sw3",
        format!("{prefix}abcd").as_bytes(),
        format!("{prefix}abc\nd").as_bytes(),
    );
}

#[test]
fn fold_buffer_flush_preserves_all_bytes_across_repeated_flushes() {
    let mut input = vec![0; 3 * 262144];
    input.extend_from_slice(b"\xff\xc2ab\n");
    for locale in ["C", "C.UTF-8"] {
        for mode in ["", "-b", "-c"] {
            assert_fold(
                locale,
                &format!("{mode} -s -w18446744073709551606"),
                &input,
                &input,
            );
        }
    }
}

#[test]
fn fold_output_limit_counts_buffer_flushes_and_inserted_newline() {
    let input = format!("x {}", "a".repeat(262144));
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for maximum in [input.len(), input.len() + 1] {
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: maximum,
            ..Default::default()
        });
        let result = shell.exec("fold -sw262144 /input");
        if maximum == input.len() {
            assert!(result.unwrap_err().to_string().contains("maxOutputBytes"));
        } else {
            let result = result.unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.stdout.len(), maximum);
            assert_eq!(result.stdout.find('\n'), Some(262144));
        }
    }
}
