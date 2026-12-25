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
fn iconv_utf7_converts_recorded_bytes_in_both_directions() {
    // Japanese pair: Debian glibc 2.42. Other pairs: the existing glibc 2.39
    // fixtures in safe-bash-command-iconv/src/encoding-families.test.ts.
    for (unicode, encoded) in [
        ("日本", "+ZeVnLA-"),
        ("A日本語😀+Z", "A+ZeVnLIqe2D3eAAAr-Z"),
        (
            "~\\!\"#$%&*;<=>@[]^_`{|}\0",
            "+AH4AXAAhACIAIwAkACUAJgAqADsAPAA9AD4AQABbAF0AXgBfAGAAewB8AH0AAA-",
        ),
        ("é-+A\n", "+AOk--+-A\n"),
        ("", ""),
        ("AZaz09'(),-./:? \t\r\n", "AZaz09'(),-./:? \t\r\n"),
    ] {
        for (from, to, input, expected) in [
            ("UTF-8", "UTF-7", unicode.as_bytes(), encoded.as_bytes()),
            ("UTF-7", "UTF-8", encoded.as_bytes(), unicode.as_bytes()),
        ] {
            let mut shell = shell(input);
            for output in ["", "-o converted"] {
                let result = shell
                    .exec(&format!("iconv -f {from} -t {to} {output} input"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{from} -> {to}: {result:?}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                let bytes = if output.is_empty() {
                    result.stdout
                } else {
                    assert_eq!(result.stdout, "");
                    shell.exec("cat converted").unwrap().stdout
                };
                assert_eq!(stream_string_to_bytes(&bytes), expected, "{from} -> {to}");
            }
        }
    }
}

#[test]
fn iconv_utf7_preserves_recorded_malformed_prefixes_and_status() {
    // Recorded glibc 2.39 shift-sequence results from encoding-failures.test.ts.
    for (input, expected, diagnostic) in [
        (
            "A+",
            "A",
            "incomplete character or shift sequence at end of buffer",
        ),
        ("A+AA-", "A", "illegal input sequence at position 4"),
        ("A+2AA-", "A", "illegal input sequence at position 5"),
        ("A+AAE!", "A\x01!", ""),
        ("A+AAE", "A\x01", ""),
        ("A+AAB-", "A\0", "illegal input sequence at position 5"),
        ("A+AA-B", "A", "illegal input sequence at position 4"),
        ("A+AA-+ACE-", "A", "illegal input sequence at position 4"),
    ] {
        let result = shell(input.as_bytes())
            .exec("iconv -f UTF-7 -t UTF-8 input")
            .unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(!diagnostic.is_empty()),
            "{input}: {result:?}"
        );
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected.as_bytes(),
            "{input}"
        );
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
    for (from, to, input, expected) in [
        ("UTF-8", "UTF-7", b"A\xffB".as_slice(), b"A".as_slice()),
        ("UTF-7", "UTF-8", b"A\xffB", b"A"),
        ("UTF-7", "ASCII", b"A+ZeVnLA-", b"A"),
        ("UTF-8", "UTF-7//IGNORE", b"A\xffB", b"AB"),
        ("UTF-7", "UTF-8//IGNORE", b"A\xffB", b"AB"),
    ] {
        let result = shell(input)
            .exec(&format!("iconv -f {from} -t {to} input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn iconv_utf7_supports_aliases_pipes_and_binary_encodings() {
    let mut shell = shell(b"+ZeVnLA-");
    for alias in ["UTF-7", "UTF7", "CSUNICODE11UTF7"] {
        let listed = shell.exec("iconv -l").unwrap();
        assert!(
            listed
                .stdout
                .lines()
                .any(|line| line == format!("{alias}//"))
        );
        let result = shell
            .exec(&format!(
                "cat input | iconv -f {} -t UTF-16BE",
                alias.to_lowercase()
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), b"\x65\xe5\x67\x2c");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("iconv -f UTF-7 -t UTF-16LE input | iconv -f UTF-16LE -t UTF-7")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "+ZeVnLA-");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn iconv_utf7_respects_limits_and_cancellation() {
    for (from, to, input) in [
        ("UTF-8", "UTF-7", "\0".repeat(64)),
        ("UTF-7", "UTF-8", "+ZeVnLA-".repeat(16)),
    ] {
        let mut shell = shell(input.as_bytes());
        for output in ["", "-o converted"] {
            let command = format!("iconv -f {from} -t {to} {output} input");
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
                        max_output_bytes: 32,
                        ..Default::default()
                    },
                    "maxOutputBytes",
                ),
                (
                    ShellLimits {
                        max_memory_bytes: 32,
                        ..Default::default()
                    },
                    "Memory",
                ),
                (
                    ShellLimits {
                        max_loop_iterations: 4,
                        ..Default::default()
                    },
                    "maxLoopIterations",
                ),
            ] {
                shell.set_limits(limits);
                let error = shell.exec(&command).unwrap_err();
                assert!(error.contains(diagnostic), "{error}");
            }
            shell.set_limits(ShellLimits::default());
            let token = CancellationToken::new();
            token.cancel();
            let error = shell
                .exec_cancellable(&command, ExecOptions::default(), token)
                .unwrap_err();
            assert!(error.contains("cancelled"), "{error}");
        }
    }
}

#[test]
fn iconv_utf7_bounds_the_final_shift_and_keeps_operand_states_separate() {
    let mut shell = shell("日本".as_bytes());
    for output in ["", "-o input"] {
        shell.set_limits(ShellLimits {
            max_output_bytes: 7,
            ..Default::default()
        });
        let error = shell
            .exec(&format!("iconv -f UTF-8 -t UTF-7 {output} input"))
            .unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat input").unwrap().stdout, "日本");
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 8,
        ..Default::default()
    });
    let result = shell.exec("iconv -f UTF-8 -t UTF-7 input").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "+ZeVnLA-");
    shell.set_limits(ShellLimits::default());
    let result = shell.exec("iconv -f UTF-8 -t UTF-7 input input").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "+ZeVnLA-+ZeVnLA-");
    assert!(!result.used_typescript_bridge);
}
