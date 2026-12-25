use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn latin3_converts_recorded_bytes_natively() {
    // Debian glibc 2.42 iconv: U+0126 (UTF-8 c4 a6) <-> ISO-8859-3 a1.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "ISO-8859-3",
            b"\xc4\xa6".as_slice(),
            b"\xa1".as_slice(),
        ),
        ("ISO-8859-3", "UTF-8", b"\xa1", b"\xc4\xa6"),
        ("ASCII", "ISO-8859-3", b"A\0\n", b"A\0\n"),
        ("ISO-8859-3", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-3", "UTF-16LE", b"\xa1", b"\x26\x01"),
        ("UTF-16BE", "ISO-8859-3", b"\x01\x26", b"\xa1"),
        ("ISO-8859-1", "UTF-8", b"\xa1\xe9", b"\xc2\xa1\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc2\xa1\xc3\xa9", b"\xa1\xe9"),
        ("UTF-8", "UTF-8", b"\xc4\xa6", b"\xc4\xa6"),
        ("UTF-8", "ISO-8859-3", b"", b""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        for output in ["", "-o converted"] {
            let result = shell
                .exec(&format!("iconv -f {from} -t {to} {output} input"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{from} -> {to}: {result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let stdout = if output.is_empty() {
                result.stdout
            } else {
                assert_eq!(result.stdout, "");
                shell.exec("cat converted").unwrap().stdout
            };
            assert_eq!(stream_string_to_bytes(&stdout), expected, "{from} -> {to}");
        }
    }
}

#[test]
fn latin3_rejects_invalid_and_unrepresentable_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "UTF-8",
            "ISO-8859-3",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-8859-3",
            b"A\xc4",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "ISO-8859-3",
            b"A\xf0\x9f\x98\x80B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-3",
            "ASCII",
            b"A\xa1B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-8859-3",
            "UTF-8",
            b"A\xa5B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("ISO-8859-3", "UTF-8//IGNORE", b"A\xa5B", b"AB", ""),
        ("UTF-8", "ISO-8859-3//IGNORE", b"A\xffB", b"AB", ""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{from} -> {to}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        if diagnostic.is_empty() {
            assert_eq!(result.stderr, "");
        } else {
            assert!(result.stderr.contains(diagnostic), "{result:?}");
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn latin3_rejects_each_undefined_byte() {
    for byte in [0xa5, 0xae, 0xbe, 0xc3, 0xd0, 0xe3, 0xf0] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            &[byte],
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("iconv -f ISO-8859-3 -t UTF-8 /input").unwrap();
        assert_eq!(result.exit_code, 1, "byte {byte:02x}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "iconv: illegal input sequence at position 0\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn latin3_lists_working_aliases() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let list = shell.exec("iconv -l").unwrap();
    assert_eq!(list.exit_code, 0);
    for alias in ["ISO-8859-3", "ISO8859-3", "LATIN3", "LATIN-3"] {
        assert!(list.stdout.lines().any(|line| line == format!("{alias}//")));
        let result = shell
            .exec(&format!(
                "printf '\\241' | iconv -f {} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "Ħ");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn latin3_preserves_caller_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[0xa1; 64],
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "iconv -f ISO-8859-3 -t UTF-8 /input";
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 32,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 64,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 32,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_memory_bytes: 300,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec(command).unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(command, ExecOptions::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
