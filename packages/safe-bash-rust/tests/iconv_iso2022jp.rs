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
fn iconv_iso2022jp_converts_recorded_bytes_natively() {
    // GNU iconv bytes: the minimal あ pair was recorded with glibc 2.42;
    // neighboring controls were recorded with glibc 2.39. No reference runs here.
    for (unicode, encoded) in [
        ("あ", b"\x1b$B$\"\x1b(B".as_slice()),
        ("A\0\n日本あいZ", b"A\0\n\x1b$BF|K\\$\"$$\x1b(BZ"),
        ("¥‾\\~", b"\x1b(J\\~\x1b(B\\~"),
        ("¥a¥", b"\x1b(J\\a\\\x1b(B"),
        ("〜‖−¢£¬", b"\x1b$B!A!B!]!q!r\"L\x1b(B"),
        ("あ\nい", b"\x1b$B$\"\x1b(B\n\x1b$B$$\x1b(B"),
        ("あ\0い", b"\x1b$B$\"\x1b(B\0\x1b$B$$\x1b(B"),
        ("", b""),
    ] {
        for (from, to, input, expected) in [
            ("UTF-8", "ISO-2022-JP", unicode.as_bytes(), encoded),
            ("iso-2022-jp", "UTF-8", encoded, unicode.as_bytes()),
        ] {
            for output in ["", "-o converted"] {
                let mut shell = shell(input);
                let result = shell
                    .exec(&format!("iconv -f {from} -t {to} {output} input"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{unicode:?} {from}: {result:?}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                let stdout = if output.is_empty() {
                    result.stdout
                } else {
                    assert_eq!(result.stdout, "");
                    shell.exec("cat converted").unwrap().stdout
                };
                assert_eq!(
                    stream_string_to_bytes(&stdout),
                    expected,
                    "{unicode:?} {from}"
                );
            }
        }
    }
    for (input, expected) in [
        (b"\x1b$@$\"".as_slice(), "あ"),
        (b"\x1b$B$\"\n$$", "あ\nい"),
        (b"\x1b$B$\"\0$$", "あ\0い"),
        (b"\x1b$B$\"\x1b$B$$", "あい"),
        (b"A\x1b(XB", "A\x1b(XB"),
        (b"A\x1b(I!", "A\x1b(I!"),
    ] {
        let result = shell(input)
            .exec("iconv -f ISO-2022-JP -t UTF-8 input")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
    let mut shell = shell(&[]);
    assert!(
        shell
            .exec("iconv -l")
            .unwrap()
            .stdout
            .lines()
            .any(|s| s == "ISO-2022-JP//")
    );
    for (command, expected) in [
        (
            "printf 'あ' | iconv -f UTF-8 -t ISO-2022-JP | iconv -f ISO-2022-JP -t UTF-8",
            "あ",
        ),
        ("printf 'A' | iconv -f ASCII -t UTF-8", "A"),
        ("printf '\\351' | iconv -f LATIN1 -t UTF-8", "é"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_iso2022jp_rejects_invalid_and_incomplete_input() {
    for (from, to, input, expected, diagnostic) in [
        (
            "ISO-2022-JP",
            "UTF-8",
            b"A\x1b".as_slice(),
            b"A".as_slice(),
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "ISO-2022-JP",
            "UTF-8",
            b"A\x1b$",
            b"A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "ISO-2022-JP",
            "UTF-8",
            b"A\x1b$B$",
            b"A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "ISO-2022-JP",
            "UTF-8",
            b"A\x1b$B$ ",
            b"A",
            "illegal input sequence at position 4",
        ),
        (
            "ISO-2022-JP",
            "UTF-8",
            b"A\xff",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "ISO-2022-JP",
            "UTF-8",
            b"\x1b$B-!",
            b"",
            "illegal input sequence at position 3",
        ),
        (
            "UTF-8",
            "ISO-2022-JP",
            "あ😀".as_bytes(),
            b"\x1b$B$\"",
            "illegal input sequence at position 3",
        ),
        (
            "UTF-8",
            "ISO-2022-JP",
            "A①".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-2022-JP",
            "A～".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-2022-JP",
            "Aｱ".as_bytes(),
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-2022-JP",
            b"A\xff",
            b"A",
            "illegal input sequence at position 1",
        ),
        (
            "UTF-8",
            "ISO-2022-JP",
            b"A\xe3\x81",
            b"A",
            "incomplete character or shift sequence at end of buffer",
        ),
        (
            "UTF-8",
            "ISO-2022-JP//IGNORE",
            "あ😀い".as_bytes(),
            b"\x1b$B$\"$$\x1b(B",
            "",
        ),
    ] {
        let result = shell(input)
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{from} {input:?}: {result:?}");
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
fn iconv_iso2022jp_respects_limits_and_cancellation() {
    for (input, command) in [
        (
            "あ".as_bytes().repeat(256),
            "iconv -f UTF-8 -t ISO-2022-JP input",
        ),
        (
            b"\x1b$B$\"".repeat(256),
            "iconv -f ISO-2022-JP -t UTF-8 input",
        ),
    ] {
        let mut shell = shell(&input);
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
                    max_output_bytes: 128,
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
    let mut shell = shell("あ".as_bytes());
    shell.set_limits(ShellLimits {
        max_output_bytes: 7,
        ..Default::default()
    });
    assert!(
        shell
            .exec("iconv -f UTF-8 -t ISO-2022-JP input")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}
