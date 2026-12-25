use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn iconv_converts_euc_jp_natively() {
    // Recorded Debian glibc 2.42 iconv pair: UTF-8 e3 81 82 <-> EUC-JP a4 a2.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "EUC-JP",
            b"\xe3\x81\x82".as_slice(),
            b"\xa4\xa2".as_slice(),
        ),
        ("EUC-JP", "UTF-8", b"\xa4\xa2", b"\xe3\x81\x82"),
        (
            "UTF-8",
            "EUC-JP",
            "A\0あ日本ｱ\n".as_bytes(),
            b"A\0\xa4\xa2\xc6\xfc\xcb\xdc\x8e\xb1\n",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\0\xa4\xa2\xc6\xfc\xcb\xdc\x8e\xb1\n",
            "A\0あ日本ｱ\n".as_bytes(),
        ),
        ("EUC-JP", "UTF-8", b"\x8f\xa2\xaf", "˘".as_bytes()),
        ("ASCII", "EUC-JP", b"A\0\n", b"A\0\n"),
        ("EUC-JP", "ASCII", b"A\0\n", b"A\0\n"),
        ("EUC-JP", "UTF-16LE", b"\xa4\xa2", b"\x42\x30"),
        ("UTF-16BE", "EUC-JP", b"\x30\x42", b"\xa4\xa2"),
        ("UTF-8", "EUC-JP", b"", b""),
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
fn iconv_euc_jp_rejects_invalid_and_incomplete_sequences() {
    for (from, to, input, expected, diagnostic) in [
        (
            "EUC-JP",
            "UTF-8",
            b"A\xffB".as_slice(),
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\xa4B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\x8e\xa0",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\x8fB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\xa2\xaf",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\xa4",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\x8e",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\x8f",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "EUC-JP",
            "UTF-8",
            b"A\x8f\xa2",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "EUC-JP",
            b"A\xffB",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "EUC-JP",
            b"A\xe3\x81",
            b"A",
            "incomplete character or shift sequence",
        ),
        (
            "UTF-8",
            "EUC-JP",
            "A😀B".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "EUC-JP",
            "ASCII",
            b"A\xa4\xa2B",
            b"A",
            "illegal input sequence at position 1",
        ),
        ("EUC-JP", "UTF-8//IGNORE", b"A\xa4B", b"AB", ""),
        ("UTF-8", "EUC-JP//IGNORE", "A😀B".as_bytes(), b"AB", ""),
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
        assert_eq!(result.exit_code, 1, "{from} -> {to}, {input:?}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        if diagnostic.is_empty() {
            assert_eq!(result.stderr, "");
        } else {
            assert!(result.stderr.contains(diagnostic), "{input:?}: {result:?}");
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_euc_jp_lists_aliases_and_preserves_binary_pipelines() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let listed = shell.exec("iconv --list").unwrap();
    for alias in ["EUC-JP", "EUCJP", "UJIS"] {
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//"))
        );
        let result = shell
            .exec(&format!(
                "printf 'あｱ' | iconv -f UTF-8 -t {alias} | iconv -f {} -t UTF-8",
                alias.to_ascii_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "あｱ");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_euc_jp_preserves_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        &b"\xa4\xa2".repeat(64),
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
    let command = "iconv -f EUC-JP -t UTF-8 input";
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 64,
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
