use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn binary_stdin_stops_with_recorded_prefix_and_failure() {
    // Recorded originals, LC_ALL=C.UTF-8, input 61 00 62 0d 0a:
    // 7.5.1 dos2unix/unix2dos: status 1, stdout 61, diagnostics below.
    // 7.5.5 dos2unix: status 1, empty stdout; unix2dos: status 1, stdout 61.
    // The virtual profile retains the converted prefix for both directions;
    // it does not promise parity with version-dependent native stdio buffers.
    let mut failures = Vec::new();
    for command in ["dos2unix", "unix2dos"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(b"a\0b\r\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        let diagnostics = format!(
            "{command}: Binary symbol 0x00 found at line 1\n{command}: Skipping binary file stdin\n"
        );
        if result.exit_code != 1
            || stream_string_to_bytes(&result.stdout) != b"a"
            || result.stderr != diagnostics
        {
            failures.push(format!("{command}: {result:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn binary_stdin_preserves_force_quiet_and_conversion_modes() {
    use safe_bash_rust::ExecutionBudget;
    use safe_bash_rust::commands::coreutils::try_run_coreutil;

    for (command, args, input, expected, status, binary) in [
        ("dos2unix", "-q", &b"a\0b\r\n"[..], &b"a"[..], 0, None),
        ("unix2dos", "--quiet", b"a\0b\n", b"a", 0, None),
        ("dos2unix", "-f", b"a\0b\r\n", b"a\0b\n", 0, None),
        ("unix2dos", "--force", b"a\0b\n", b"a\0b\r\n", 0, None),
        ("dos2unix", "-f -s", b"a\0b\r\n", b"a", 1, Some((0, 1))),
        ("unix2dos", "-s -f", b"a\0b\n", b"a\0b\r\n", 0, None),
        (
            "dos2unix",
            "-e",
            b"a\r\nb\x01tail",
            b"a\nb",
            1,
            Some((1, 2)),
        ),
        (
            "unix2dos",
            "-e -l",
            b"a\nb\x1ftail",
            b"a\r\n\r\nb",
            1,
            Some((31, 2)),
        ),
        (
            "dos2unix",
            "-c mac",
            b"a\rb\x01tail",
            b"a\nb",
            1,
            Some((1, 2)),
        ),
        (
            "unix2dos",
            "-c mac",
            b"a\r\nb\x01tail",
            b"a\r\nb",
            1,
            Some((1, 2)),
        ),
        ("dos2unix", "", b"\0tail", b"", 1, Some((0, 1))),
        (
            "unix2dos",
            "-b",
            b"\xef\xbb\xbfa\0tail",
            b"\xef\xbb\xbfa",
            1,
            Some((0, 1)),
        ),
        (
            "dos2unix",
            "",
            b"\xef\xbb\xbfa\0tail",
            b"a",
            1,
            Some((0, 1)),
        ),
        (
            "dos2unix",
            "",
            b"\t\x0c\r\na\x7f\xc3\xa9",
            b"\t\x0c\na\x7f\xc3\xa9",
            0,
            None,
        ),
        (
            "unix2dos",
            "",
            b"\t\x0c\na\x7f\xc3\xa9",
            b"\t\x0c\r\na\x7f\xc3\xa9",
            0,
            None,
        ),
        ("dos2unix", "", b"", b"", 0, None),
    ] {
        let result = try_run_coreutil(
            command,
            &args
                .split_whitespace()
                .map(String::from)
                .collect::<Vec<_>>(),
            &bytes_to_stream_string(input),
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{command} {args}"
        );
        assert_eq!(result.exit_code, status, "{command} {args}");
        let stderr = binary.map_or_else(String::new, |(byte, line)| format!(
            "{command}: Binary symbol 0x{byte:02X} found at line {line}\n{command}: Skipping binary file stdin\n"
        ));
        assert_eq!(result.stderr, stderr, "{command} {args}");
    }
}

#[test]
fn binary_regular_files_are_skipped_without_publishing_prefixes() {
    for command in ["dos2unix", "unix2dos"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for args in ["/input", "-q /input", "-n /input /output", "-O /input"] {
            let setup = shell
                .exec("printf 'a\\0b\\r\\n' > /input; printf keep > /output")
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell.exec(&format!("{command} {args}")).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            let files = shell.exec("cat /input /output").unwrap();
            assert_eq!(stream_string_to_bytes(&files.stdout), b"a\0b\r\nkeep");
        }
    }
}

#[test]
fn binary_stdin_stops_on_utf16_characters() {
    for (command, input, expected) in [
        ("dos2unix", &b"\xff\xfea\0\r\0\n\0\0\0b\0"[..], &b"a\n"[..]),
        (
            "unix2dos -u",
            &b"\xfe\xff\0a\0\n\0\0\0b"[..],
            &b"\xfe\xff\0a\0\r\0\n"[..],
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert_eq!(result.exit_code, 1);
        let direction = command.split_whitespace().next().unwrap();
        assert_eq!(
            result.stderr,
            format!(
                "{direction}: Binary symbol 0x0000 found at line 2\n{direction}: Skipping binary file stdin\n"
            )
        );
    }
}
