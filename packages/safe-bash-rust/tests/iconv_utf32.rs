use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn utf32_converts_binary_bytes_natively() {
    // The first pair is recorded from Debian glibc 2.42 iconv (C.UTF-8).
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "UTF-32",
            b"\xf0\x9f\x98\x80".as_slice(),
            b"\xff\xfe\0\0\0\xf6\x01\0".as_slice(),
        ),
        (
            "UTF-32",
            "UTF-8",
            b"\xff\xfe\0\0\0\xf6\x01\0",
            b"\xf0\x9f\x98\x80",
        ),
        (
            "UTF-32",
            "UTF-8",
            b"\0\0\xfe\xff\0\x01\xf6\0",
            b"\xf0\x9f\x98\x80",
        ),
        ("UTF-32", "UTF-8", b"\0\xf6\x01\0", b"\xf0\x9f\x98\x80"),
        (
            "UTF-8",
            "UTF-32LE",
            b"A\0\xf0\x9f\x98\x80",
            b"A\0\0\0\0\0\0\0\0\xf6\x01\0",
        ),
        (
            "UTF-8",
            "UTF-32BE",
            b"A\0\xf0\x9f\x98\x80",
            b"\0\0\0A\0\0\0\0\0\x01\xf6\0",
        ),
        (
            "UTF-32LE",
            "UTF-32BE",
            b"\xff\xfe\0\0A\0\0\0",
            b"\0\0\xfe\xff\0\0\0A",
        ),
        (
            "UTF-32BE",
            "UTF-32LE",
            b"\0\0\xfe\xff\0\0\0A",
            b"\xff\xfe\0\0A\0\0\0",
        ),
        ("UTF-32LE", "UTF-8", b"\xff\xff\x10\0", b"\xf4\x8f\xbf\xbf"),
        ("UTF-16BE", "UTF-32LE", b"\xd8\x3d\xde\0", b"\0\xf6\x01\0"),
        ("UTF-32BE", "UTF-16LE", b"\0\x01\xf6\0", b"\x3d\xd8\0\xde"),
        ("ISO-8859-1", "UTF-8", b"A\xe9", b"A\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"A\xc3\xa9", b"A\xe9"),
        ("ASCII", "UTF-8", b"A\0\n", b"A\0\n"),
        ("UTF-8", "ASCII", b"A\0\n", b"A\0\n"),
        ("UTF-8", "UTF-32", b"", b""),
        ("UTF-32", "UTF-8", b"\xff\xfe\0\0", b""),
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
fn utf32_lists_and_accepts_aliases() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let list = shell.exec("iconv --list").unwrap();
    assert_eq!(list.exit_code, 0);
    for alias in [
        "UTF-32", "UTF32", "UTF-32LE", "UTF32LE", "UTF-32BE", "UTF32BE",
    ] {
        assert!(
            list.stdout.lines().any(|line| line == format!("{alias}//")),
            "{alias}"
        );
        let alias = alias.to_ascii_lowercase();
        let result = shell
            .exec(&format!(
                "printf 'A😀' | iconv -f UTF-8 -t {alias} | iconv -f {alias} -t UTF-8"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "A😀");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn utf32_rejects_invalid_scalars_and_incomplete_units() {
    for (from, to, input, expected, diagnostic) in [
        (
            "UTF-32LE",
            "UTF-8",
            b"A\0\0\0\0\xd8\0\0B\0\0\0".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 4",
        ),
        (
            "UTF-32BE",
            "UTF-8",
            b"\0\0\0A\0\0\xdf\xff",
            b"A",
            "illegal input sequence at position 4",
        ),
        (
            "UTF-32LE",
            "UTF-8",
            b"A\0\0\0\0\0\x11\0",
            b"A",
            "illegal input sequence at position 4",
        ),
        (
            "UTF-32BE",
            "UTF-8",
            b"\0\0\0A\xff\xff\xff\xff",
            b"A",
            "illegal input sequence at position 4",
        ),
        (
            "UTF-32",
            "UTF-8",
            b"\xff\xfe\0\0A\0\0\0\0\xd8\0\0",
            b"A",
            "illegal input sequence at position 8",
        ),
        (
            "UTF-32LE",
            "UTF-8",
            b"A\0\0\0B",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-32BE",
            "UTF-8",
            b"\0\0\0A\0\0",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-32",
            "UTF-8",
            b"\xff\xfe\0",
            b"",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-32LE",
            "ASCII",
            b"A\0\0\0\0\xf6\x01\0",
            b"A",
            "illegal input sequence at position 4",
        ),
        (
            "UTF-8",
            "UTF-32LE",
            b"A\xffB",
            b"A\0\0\0",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-32LE",
            "UTF-8//IGNORE",
            b"A\0\0\0\0\xd8\0\0B\0\0\0",
            b"AB",
            "",
        ),
        (
            "UTF-32LE",
            "UTF-8//IGNORE",
            b"A\0\0\0B",
            b"A",
            "incomplete character or shift sequence",
        ),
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
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("iconv -f {from} -t {to} /input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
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
fn utf32_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &[b'A'; 64],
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
    let command = "iconv -f UTF-8 -t UTF-32 /input";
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
                max_output_bytes: 128,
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
                max_memory_bytes: 512,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_loop_iterations: 2,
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
    shell.exec("printf KEEP > /converted").unwrap();
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    let error = shell.exec(&format!("{command} -o /converted")).unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("cat /converted").unwrap().stdout, "KEEP");
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(command, ExecOptions::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
