use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn date_records_match_recorded_gnu_results() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.7-3 (Debian trixie) stdout/status. The invalid
    // record keeps the native diagnostic wording; no reference process is run.
    for (input, stdout, status) in [
        (
            "@0\0ignored\n@2\n",
            "1970-01-01 00:00:00.000000000|0\n1970-01-01 00:00:02.000000000|2\n",
            0,
        ),
        ("@0\0@4\n", "1970-01-01 00:00:00.000000000|0\n", 0),
        (
            "@0\n@1\n",
            "1970-01-01 00:00:00.000000000|0\n1970-01-01 00:00:01.000000000|1\n",
            0,
        ),
        (
            "@0\ninvalid\n@2\n",
            "1970-01-01 00:00:00.000000000|0\n1970-01-01 00:00:02.000000000|2\n",
            1,
        ),
        (
            "@-0.000000001\n@1.234567891\n",
            "1969-12-31 23:59:59.999999999|-1\n1970-01-01 00:00:01.234567891|1\n",
            0,
        ),
    ] {
        let saved = shell
            .exec_with_options(
                "cat > /dates",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(saved.exit_code, 0, "{saved:?}");
        for source in ["/dates", "-"] {
            let result = shell
                .exec_with_options(
                    &format!("TZ=UTC0 date -f {source} '+%F %T.%N|%s'"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, status, "{source}, {input:?}: {result:?}");
            assert_eq!(result.stdout, stdout, "{source}, {input:?}");
            assert_eq!(
                result.stderr,
                if status == 0 {
                    ""
                } else {
                    "date: unsupported or invalid date: invalid\n"
                }
            );
            assert!(!result.used_typescript_bridge);
        }
        assert_eq!(shell.exec("cat /dates").unwrap().stdout, input);
    }
}

#[test]
fn date_nul_suffix_preserves_raw_bytes_and_unterminated_records() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Exercise chunk boundaries, invalid UTF-8 after NUL, CRLF, and final EOF.
    let chunks = [b"@0\0".to_vec(), b"\xffignored\r\n@2\0@4".to_vec()];
    let result = shell
        .exec_with_stream("date -u -f - +%s", chunks.into_iter().map(Ok))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "0\n2\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn date_nul_suffix_counts_toward_file_input_limit() {
    let input = "@0\0ignored\n@2\n";
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let saved = shell
        .exec_with_options(
            "cat > /dates",
            ExecOptions {
                stdin: Some(input.into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(saved.exit_code, 0, "{saved:?}");
    for max_input_bytes in [input.len() - 1, input.len()] {
        shell.set_limits(ShellLimits {
            max_input_bytes,
            ..Default::default()
        });
        let result = shell.exec("date -u -f /dates +%s");
        if max_input_bytes < input.len() {
            let error = result.unwrap_err();
            assert!(error.contains("maxInputBytes"), "{error}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "0\n2\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
