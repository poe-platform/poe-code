use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn gb18030_converts_recorded_bytes_natively() {
    // Recorded Debian glibc 2.42 iconv pair: UTF-8 f0 9f 98 80 <-> GB18030 94 39 fc 36.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "GB18030",
            b"\xf0\x9f\x98\x80".as_slice(),
            b"\x94\x39\xfc\x36".as_slice(),
        ),
        ("GB18030", "UTF-8", b"\x94\x39\xfc\x36", b"\xf0\x9f\x98\x80"),
        // Neighboring pairs recorded with glibc 2.39; retain non-web GB18030 mappings.
        ("UTF-8", "GB18030", "\u{e5e5}".as_bytes(), b"\xa3\xa0"),
        ("GB18030", "UTF-8", b"\xa3\xa0", "\u{e5e5}".as_bytes()),
        (
            "UTF-8",
            "GB18030",
            "\u{e0000}".as_bytes(),
            b"\xd3\x36\x95\x38",
        ),
        (
            "GB18030",
            "UTF-8",
            b"\xd3\x36\x95\x38",
            "\u{e0000}".as_bytes(),
        ),
        (
            "UTF-8",
            "GB18030",
            "A\0中文€\u{80}😀".as_bytes(),
            b"A\0\xd6\xd0\xce\xc4\xa2\xe3\x81\x30\x81\x30\x94\x39\xfc\x36",
        ),
        (
            "GB18030",
            "UTF-8",
            b"A\0\xd6\xd0\xce\xc4\xa2\xe3\x81\x30\x81\x30\x94\x39\xfc\x36",
            "A\0中文€\u{80}😀".as_bytes(),
        ),
        (
            "UTF-8",
            "GB18030",
            "\u{10ffff}".as_bytes(),
            b"\xe3\x32\x9a\x35",
        ),
        (
            "GB18030",
            "UTF-8",
            b"\xe3\x32\x9a\x35",
            "\u{10ffff}".as_bytes(),
        ),
        (
            "GB18030",
            "UTF-16LE",
            b"\x94\x39\xfc\x36",
            b"\x3d\xd8\0\xde",
        ),
        (
            "UTF-16BE",
            "GB18030",
            b"\xd8\x3d\xde\0",
            b"\x94\x39\xfc\x36",
        ),
        ("ASCII", "UTF-8", b"A\0\n", b"A\0\n"),
        ("UTF-8", "ASCII", b"A\0\n", b"A\0\n"),
        ("ISO-8859-1", "UTF-8", b"\xe9", b"\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\xa9", b"\xe9"),
        ("UTF-8", "GB18030", b"", b""),
        ("GB18030", "UTF-8", b"", b""),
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
fn gb18030_lists_encoding_and_preserves_binary_pipelines() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let listed = shell.exec("iconv -l").unwrap();
    assert_eq!(listed.exit_code, 0);
    assert!(listed.stdout.lines().any(|line| line == "GB18030//"));
    let result = shell
        .exec("printf 'A中文😀' | iconv -f UTF-8 -t gb18030 | iconv -f gb18030 -t UTF-8")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A中文😀");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn gb18030_rejects_invalid_and_incomplete_input() {
    for (from, to, input, incomplete) in [
        ("GB18030", "UTF-8", b"A\x80B".as_slice(), false),
        ("GB18030", "UTF-8", b"A\xffB", false),
        ("GB18030", "UTF-8", b"A\x81\x7fB", false),
        ("GB18030", "UTF-8", b"A\x81\x30\x20\x30", false),
        ("GB18030", "UTF-8", b"A\x81\x30\x81\x40", false),
        ("GB18030", "UTF-8", b"A\xe3\x32\x9a\x36", false),
        ("GB18030", "UTF-8", b"A\xfe\x39\xfe\x39", false),
        ("GB18030", "UTF-8", b"A\x81", true),
        ("GB18030", "UTF-8", b"A\x81\x30", true),
        ("GB18030", "UTF-8", b"A\x81\x30\x20", true),
        ("GB18030", "UTF-8", b"A\x81\x30\x81", true),
        ("UTF-8", "GB18030", b"A\xffB", false),
        ("UTF-8", "GB18030", b"A\xed\xa0\x80", false),
        ("UTF-8", "GB18030", b"A\xf0\x9f", true),
        ("GB18030", "ASCII", b"A\x94\x39\xfc\x36B", false),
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
        assert_eq!(result.exit_code, 1, "{from} -> {to} {input:?}: {result:?}");
        assert_eq!(result.stdout, "A");
        assert_eq!(
            result.stderr,
            if incomplete {
                "iconv: incomplete character or shift sequence at end of buffer\n"
            } else {
                "iconv: illegal input sequence at position 1\n"
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn gb18030_ignore_retains_conversion_failure_status() {
    for (from, to, input) in [
        ("GB18030", "UTF-8", b"A\x80B".as_slice()),
        ("UTF-8", "GB18030", b"A\xffB"),
        ("GB18030", "ASCII", b"A\x94\x39\xfc\x36B"),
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
        for option in ["-c", "//IGNORE"] {
            let command = if option == "-c" {
                format!("iconv -c -f {from} -t {to} /input")
            } else {
                format!("iconv -f {from} -t {to}//IGNORE /input")
            };
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(result.stdout, "AB");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn gb18030_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, input) in [
        (b"/unicode".as_slice(), "\u{80}".repeat(64).into_bytes()),
        (b"/encoded", b"\x81\x30\x81\x30".repeat(64)),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            &input,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "iconv -f UTF-8 -t GB18030 /unicode",
        "iconv -f GB18030 -t UTF-8 /encoded",
    ] {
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
            assert!(error.contains(diagnostic), "{command}: {error}");
        }
        shell.set_limits(ShellLimits::default());
        let token = CancellationToken::new();
        token.cancel();
        let error = shell
            .exec_cancellable(command, ExecOptions::default(), token)
            .unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
    }
}
