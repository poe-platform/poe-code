use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn euc_kr_converts_recorded_bytes_natively() {
    // Recorded Debian glibc 2.42 iconv pair: UTF-8 ed 95 9c <-> EUC-KR c7 d1.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "EUC-KR",
            b"\xed\x95\x9c".as_slice(),
            b"\xc7\xd1".as_slice(),
        ),
        ("EUC-KR", "UTF-8", b"\xc7\xd1", b"\xed\x95\x9c"),
        ("ASCII", "EUC-KR", b"A\0\n", b"A\0\n"),
        ("EUC-KR", "ASCII", b"A\0\n", b"A\0\n"),
        ("EUC-KR", "UTF-16LE", b"\xc7\xd1", b"\x5c\xd5"),
        ("UTF-16BE", "EUC-KR", b"\xd5\x5c", b"\xc7\xd1"),
        ("ISO-8859-1", "UTF-8", b"\xe9", b"\xc3\xa9"),
        ("UTF-8", "ISO-8859-1", b"\xc3\xa9", b"\xe9"),
        ("UTF-8", "UTF-8", b"\xed\x95\x9c", b"\xed\x95\x9c"),
        ("UTF-8", "EUC-KR", b"", b""),
        ("EUC-KR", "UTF-8", b"", b""),
        // EUC-KR preserves C1 controls, unlike the WHATWG CP949 decoder.
        ("EUC-KR", "UTF-8", b"\x80\x9f", b"\xc2\x80\xc2\x9f"),
        ("UTF-8", "EUC-KR", b"\xc2\x80\xc2\x9f", b"\x80\x9f"),
        ("EUC-KR", "UTF-8", b"\x81A", b"\xc2\x81A"),
        ("EUC-KR", "UTF-8", b"\xa2\xe6\xa2\xe7", "€®".as_bytes()),
        ("UTF-8", "EUC-KR", "€®".as_bytes(), b"\xa2\xe6\xa2\xe7"),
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
fn euc_kr_lists_aliases_and_preserves_pipeline_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let list = shell.exec("iconv --list").unwrap();
    assert_eq!(list.exit_code, 0);
    for alias in ["EUC-KR", "EUCKR"] {
        assert!(list.stdout.lines().any(|line| line == format!("{alias}//")));
        let result = shell
            .exec(&format!(
                "printf 'A한\\000' | iconv -f UTF-8 -t {} | iconv -f {alias} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(stream_string_to_bytes(&result.stdout), "A한\0".as_bytes());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn euc_kr_rejects_invalid_incomplete_and_unrepresentable_input() {
    // Neighboring glibc controls: preserve the valid prefix and fail, without
    // accepting CP949 extensions or replacing invalid characters with entities.
    for (from, to, input, expected, diagnostic) in [
        (
            "EUC-KR",
            "UTF-8",
            b"A\xc7".as_slice(),
            b"A".as_slice(),
            "incomplete character or shift sequence",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xff",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xa0",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xc7B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xc9\xa1",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xfe\xa1",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xa2\xe9",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xa1\xff",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "UTF-8",
            b"A\xff\xa1",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "EUC-KR",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "EUC-KR",
            b"A\xed\x95",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "EUC-KR",
            "A😀B".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "EUC-KR",
            "A갂B".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-KR",
            "ASCII",
            b"A\xc7\xd1",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("EUC-KR", "UTF-8//IGNORE", b"A\xa1\xffB", b"AB", ""),
        (
            "EUC-KR",
            "UTF-8//IGNORE",
            b"A\xc7",
            b"A",
            "incomplete character or shift sequence",
        ),
        ("UTF-8", "EUC-KR//IGNORE", "A갂B".as_bytes(), b"AB", ""),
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
        assert_eq!(result.exit_code, 1, "{from} -> {to}, {input:?}: {result:?}");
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
fn euc_kr_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, input) in [
        (b"/input".as_slice(), b"\xc7\xd1".repeat(64)),
        (b"/unicode", "한".repeat(64).into_bytes()),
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
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "iconv -f EUC-KR -t UTF-8 /input",
        "iconv -f UTF-8 -t EUC-KR /unicode",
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
                    max_loop_iterations: 8,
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
}
