use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn transliteration_respects_locale_and_preserves_binary_output() {
    // Recorded glibc 2.42 case: 636166c3a920c3bc -> 636166652075 in C.UTF-8.
    for (locale, expected) in [
        ("C.UTF-8", "cafe u"),
        ("C.utf8", "cafe u"),
        ("C", "caf? ?"),
        ("POSIX", "caf? ?"),
        ("", "caf? ?"),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input",
            "café ü".as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), locale.into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        for output in ["", "-o converted"] {
            let result = shell
                .exec(&format!("iconv -f UTF-8 -t ASCII//TRANSLIT {output} input"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale}: {result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let stdout = if output.is_empty() {
                result.stdout
            } else {
                assert_eq!(result.stdout, "");
                shell.exec("cat converted").unwrap().stdout
            };
            assert_eq!(stream_string_to_bytes(&stdout), expected.as_bytes());
        }
    }

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, expected) in [
        (
            "LC_ALL=C.UTF-8 printf 'café ü é ß€😀' | LC_ALL=C.UTF-8 iconv -t ASCII//TRANSLIT",
            b"cafe u e ssEUR?".as_slice(),
        ),
        (
            "printf '日é😀本' | LC_ALL=C.UTF-8 iconv -f UTF-8 -t ISO-2022-JP//TRANSLIT | iconv -f ISO-2022-JP -t UTF-8",
            "日e?本".as_bytes(),
        ),
        (
            "printf 'éü' | LC_ALL=C.UTF-8 iconv -f UTF-8 -t ISO-8859-1//TRANSLIT",
            b"\xe9\xfc",
        ),
        (
            "printf 'A\\000é' | LC_ALL=C.UTF-8 iconv -f UTF-8 -t UTF-8//TRANSLIT",
            b"A\0\xc3\xa9",
        ),
        (
            "printf 'é' | LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8 iconv -f UTF-8 -t ASCII//TRANSLIT",
            b"?",
        ),
        (
            "printf 'é' | LC_ALL= LC_CTYPE=C.UTF-8 LANG=C iconv -f UTF-8 -t ASCII//TRANSLIT",
            b"e",
        ),
        (
            "printf 'é' | LC_ALL= LC_CTYPE= LANG=C.UTF-8 iconv -f UTF-8 -t ASCII//TRANSLIT",
            b"e",
        ),
        (
            "printf 'A\\000B' | LC_ALL=C.UTF-8 iconv -f ASCII -t UTF-8",
            b"A\0B",
        ),
        (
            "printf 'é' | LC_ALL=C.UTF-8 iconv -f UTF-8 -t ISO-8859-1",
            b"\xe9",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn transliteration_does_not_hide_invalid_or_incomplete_input() {
    for (input, target, expected, diagnostic) in [
        (
            b"caf\xc3\xa9\xffB".as_slice(),
            "ASCII//TRANSLIT",
            b"cafe".as_slice(),
            "illegal input sequence at position 5",
        ),
        (
            b"caf\xc3\xa9\xc3",
            "ASCII//TRANSLIT",
            b"cafe",
            "incomplete character or shift sequence at end of buffer",
        ),
        (b"caf\xc3\xa9\xffB", "ASCII//TRANSLIT//IGNORE", b"cafeB", ""),
        (
            b"caf\xc3\xa9",
            "ASCII",
            b"caf",
            "illegal input sequence at position 3",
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
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec(&format!("iconv -f UTF-8 -t {target} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert_eq!(
            result.stderr,
            if diagnostic.is_empty() {
                String::new()
            } else {
                format!("iconv: {diagnostic}\n")
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn transliteration_obeys_execution_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        "é€".repeat(32).as_bytes(),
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
    let command = "iconv -f UTF-8 -t ASCII//TRANSLIT input";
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
