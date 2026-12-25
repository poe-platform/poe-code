use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn write_first_matches_recorded_gnu_49() {
    // Recorded GNU sed 4.9 bytes/status; no reference process or host files.
    for (args, input, extra, stdout, output) in [
        (
            "'N;W output'",
            b"a\nb\nc\n".as_slice(),
            b"R1\nR2".as_slice(),
            b"a\nb\nc\n".as_slice(),
            b"a\n".as_slice(),
        ),
        ("'N;W output'", b"a\nb\n", b"R1\nR2\n", b"a\nb\n", b"a\n"),
        ("'W output'", b"a\nb\n", b"R1\nR2\n", b"a\nb\n", b"a\nb\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf OLD >output; chmod 644 output")
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            shell
                .exec_with_options(
                    "cat >extra; chmod 644 extra",
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(extra)),
                        ..Default::default()
                    }
                )
                .unwrap()
                .exit_code,
            0
        );
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), stdout, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stream_string_to_bytes(&shell.exec("cat output").unwrap().stdout),
            output
        );
        assert_eq!(
            stream_string_to_bytes(&shell.exec("cat extra").unwrap().stdout),
            extra
        );
        assert_eq!(
            shell.exec("stat -c '%F %a' extra output").unwrap().stdout,
            "regular file 644\nregular file 644\n"
        );
    }
}

#[test]
fn write_first_preserves_record_boundaries_and_shared_file_state() {
    for (args, input, stdout, output) in [
        (
            "'W output'",
            b"a\nb".as_slice(),
            b"a\nb".as_slice(),
            b"a\nb".as_slice(),
        ),
        ("'N;W output'", b"a\nb", b"a\nb", b"a\n"),
        ("-n 'N;W output'", b"a\nb\n", b"", b"a\n"),
        ("-z 'N;W output'", b"a\nb\0c\0", b"a\nb\0c\0", b"a\nb\0"),
        (
            "'N;W output'",
            b"\xff\xc3\xa9\0\nlast",
            b"\xff\xc3\xa9\0\nlast",
            b"\xff\xc3\xa9\0\n",
        ),
        ("'W output'", b"", b"", b""),
        ("'2W output'", b"a\n", b"a\n", b""),
        ("'1,2W output'", b"a\nb\nc\n", b"a\nb\nc\n", b"a\nb\n"),
        ("'1!W output'", b"a\nb\n", b"a\nb\n", b"b\n"),
        (
            "-n -e N -e 'W output' -e 'w output' -e 's/a/A/w output'",
            b"a\nb",
            b"",
            b"a\na\nb\nA\nb",
        ),
        ("'1{N;W output\n}'", b"a\nb\n", b"a\nb\n", b"a\n"),
    ] {
        for locale in ["C", "C.UTF-8"] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            shell.exec("printf OLD >output").unwrap();
            let result = shell
                .exec_with_options(
                    &format!("sed {args}"),
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(input)),
                        env: [("LC_ALL".into(), locale.into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {args}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                stdout,
                "{locale} {args}"
            );
            assert_eq!(result.stderr, "", "{locale} {args}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                stream_string_to_bytes(&shell.exec("cat output").unwrap().stdout),
                output,
                "{locale} {args}"
            );
        }
    }
}

#[test]
fn write_first_rejects_posix_and_missing_filename_before_file_effects() {
    for args in ["--posix 'W output'", "-e 'W output' -e W"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.exec("printf OLD >output").unwrap();
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some("a\nb\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat output").unwrap().stdout, "OLD");
    }
}
