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
            env: [("LC_ALL".into(), "C".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn iconv_accepts_empty_target_suffix() {
    // Recorded Debian glibc 2.42 result: UTF-8 -> ASCII//, 41 -> 41, status 0.
    for (from, to, input, expected) in [
        ("UTF-8", "ASCII//", b"A".as_slice(), b"A".as_slice()),
        ("ASCII", "UTF-8//", b"A\0\n", b"A\0\n"),
        ("LATIN1", "UTF-8//", b"\xe9", b"\xc3\xa9"),
        ("UTF-8", "LATIN1//", b"\xc3\xa9", b"\xe9"),
    ] {
        let result = shell(input)
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{to}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_accepts_comma_separated_target_modifiers() {
    // Recorded Debian glibc 2.42 result: ASCII//IGNORE,TRANSLIT, c3a9 -> 3f, status 0.
    for suffix in [
        "IGNORE,TRANSLIT",
        "TRANSLIT,IGNORE",
        "iGnOrE,tRaNsLiT",
        "IGNORE//TRANSLIT",
        "TRANSLIT//IGNORE",
        ",IGNORE,,TRANSLIT,",
        "//IGNORE,TRANSLIT//",
    ] {
        for (input, expected, status) in [
            (b"\xc3\xa9".as_slice(), b"?".as_slice(), 0),
            (b"A\0\xff\xc3\xa9B", b"A\0?B", 1),
        ] {
            let result = shell(input)
                .exec(&format!("iconv -f UTF-8 -t ASCII//{suffix} input"))
                .unwrap();
            assert_eq!(result.exit_code, status, "{suffix}: {result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn iconv_target_suffix_preserves_conversion_failures_and_rejects_unknown_modifiers() {
    for (target, expected, diagnostic) in [
        (
            "ASCII//",
            b"A".as_slice(),
            "illegal input sequence at position 1",
        ),
        ("ASCII//IGNORE,", b"AB", ""),
        (
            "ASCII//IGNORE,UNKNOWN",
            b"",
            "unsupported encoding suffix: ASCII//IGNORE,UNKNOWN",
        ),
    ] {
        let result = shell(b"A\xffB")
            .exec(&format!("iconv -f UTF-8 -t {target} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{target}: {result:?}");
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
fn iconv_target_modifiers_preserve_limits_and_cancellation() {
    let mut shell = shell(&[b'A'; 64]);
    let command = "iconv -f UTF-8 -t UTF-16LE//IGNORE,TRANSLIT input";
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
