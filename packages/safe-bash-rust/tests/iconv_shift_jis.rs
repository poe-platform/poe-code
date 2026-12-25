use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

fn shell(input: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn iconv_shift_jis_converts_recorded_bytes_natively() {
    // Compact GNU iconv reference bytes; no reference process runs in tests.
    for (from, to, input, expected) in [
        (
            "UTF-8",
            "SHIFT_JIS",
            "あ".as_bytes(),
            b"\x82\xa0".as_slice(),
        ),
        ("SHIFT_JIS", "UTF-8", b"\x82\xa0", "あ".as_bytes()),
        (
            "shift_jis",
            "UTF-8",
            b"A\0\n\xa1\xdf\x93\xfa\x96\x7b",
            "A\0\n｡ﾟ日本".as_bytes(),
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "A\0\n｡ﾟ日本".as_bytes(),
            b"A\0\n\xa1\xdf\x93\xfa\x96\x7b",
        ),
        ("SHIFT_JIS", "UTF-16LE", b"\x82\xa0", b"\x42\x30"),
        ("UTF-16BE", "SHIFT_JIS", b"\x30\x42", b"\x82\xa0"),
        ("ASCII", "SHIFT_JIS", b"A\0\n", b"A\0\n"),
        ("LATIN1", "UTF-8", b"\xe9", b"\xc3\xa9"),
        ("SHIFT_JIS", "UTF-8", b"", b""),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"\x5c\x7e\x81\x5f\x81\x60\x81\x61\x81\x7c\x81\x91\x81\x92\x81\xca",
            "¥‾＼〜‖−¢£¬".as_bytes(),
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "¥‾＼〜‖−¢£¬".as_bytes(),
            b"\x5c\x7e\x81\x5f\x81\x60\x81\x61\x81\x7c\x81\x91\x81\x92\x81\xca",
        ),
    ] {
        let mut shell = shell(input);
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
    let mut shell = shell(&[]);
    assert!(
        shell
            .exec("iconv -l")
            .unwrap()
            .stdout
            .lines()
            .any(|s| s == "SHIFT_JIS//")
    );
    let result = shell
        .exec("printf '\\202\\240' | iconv -f SHIFT_JIS -t UTF-8")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "あ");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn iconv_shift_jis_rejects_malformed_and_unrepresentable_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\x87".as_slice(),
            b"A".as_slice(),
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "A\u{80}".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\x81\xad",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\x82".as_slice(),
            b"A".as_slice(),
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\x82 B",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\x80",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\xa0",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\xff",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\x87\x40",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\xed\x40",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "UTF-8",
            b"A\xf0\x40",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "SHIFT_JIS",
            "ASCII",
            b"A\x82\xa0",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            b"A\xff",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "あ😀".as_bytes(),
            b"\x82\xa0",
            "illegal input sequence at position 3",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "A①".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "A～".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "A∥".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "SHIFT_JIS",
            "A－".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        ("SHIFT_JIS", "UTF-8//IGNORE", b"A\x82 B", b"A B", ""),
        (
            "UTF-8",
            "SHIFT_JIS//IGNORE",
            "あ😀い".as_bytes(),
            b"\x82\xa0\x82\xa2",
            "",
        ),
    ] {
        let result = shell(input)
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{from} -> {to}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{result:?}"
        );
        let stderr = if diagnostic.is_empty() {
            String::new()
        } else {
            format!("iconv: {diagnostic}\n")
        };
        assert_eq!(result.stderr, stderr);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_shift_jis_respects_limits_and_cancellation() {
    let mut shell = shell(&[0x82, 0xa0].repeat(256));
    let command = "iconv -f SHIFT_JIS -t UTF-8 input";
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_loop_iterations: 8,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_input_bytes: 128,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 600,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 256,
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
