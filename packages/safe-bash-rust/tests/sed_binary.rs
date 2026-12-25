use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_binary_options_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9 results; no reference process or host files at test time.
    for args in ["-b 's/a/X/g'", "--binary 's/a/X/g'", "-b 's/a/X/'"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some("a\nb\n".into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), b"X\nb\n", "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn sed_binary_options_preserve_bytes_and_grouped_options() {
    for args in [
        "'s/a/X/g'",
        "-b 's/a/X/g'",
        "--binary 's/a/X/g'",
        "-bn 's/a/X/gp'",
        "-nbE 's/(a)/X/gp'",
        "-be's/a/X/g'",
    ] {
        for locale in ["C", "C.UTF-8"] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec_with_options(
                    &format!("sed {args}"),
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(b"a\r\na\0\xff\xc3\xa9\x1a")),
                        env: [("LC_ALL".into(), locale.into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {args}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                b"X\r\nX\0\xff\xc3\xa9\x1a",
                "{locale} {args}"
            );
            assert_eq!(result.stderr, "", "{locale} {args}");
            assert!(!result.used_typescript_bridge, "{args}");
        }
    }
}
