use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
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
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn removes_inclusive_display_columns() {
    // Recorded util-linux 2.41 cases from safe-bash-command-colrm.
    for (args, input, expected) in [
        ("2 4", "abcdef\n", "aef\n"),
        ("2", "abcdef\nabc", "a\na"),
        ("", "ab\u{8}c\t\n", "ab\u{8}c\t\n"),
        ("0", "abc\n", "abc\n"),
        ("2 0", "abc\n", "a\n"),
        ("20 30", "abc\n", "abc\n"),
        ("2 4", "a\tZ\n", "a    Z\n"),
        ("2 4", "abc\u{8}Xdef\n", "aef\n"),
        ("2 4", "aé界z\n", "az\n"),
        ("2 4", "界a\n", " \n"),
        ("1 1", "界a\n", " a\n"),
        ("2 4", "\n\n", "\n\n"),
        ("2 4", "a\t\n", "a\n"),
        ("2 4", "a\t", "a"),
        ("1 1", "界\n", "\n"),
        ("1 1", "界", ""),
        ("2 4", "a\t\nabcde\n", "a\nae\n"),
        ("1 1", "界ab\n", " ab\n"),
        ("2 4", "a\tXY\n", "a    XY\n"),
        ("2 4", "界\n", " \n"),
        ("4 2", "abcdZ\n", "abc  Z\n"),
        ("4 2", "abc\tZ\n", "abc      Z\n"),
        ("4 2", "a\tZ\n", "a        Z\n"),
        ("4 2", "abcd\n", "abc\n"),
        (
            "2 2",
            "\u{8}a\0\r\u{1}\u{7f}\u{85}z\n",
            "\u{8}a\0\r\u{1}\u{7f}\u{85}\n",
        ),
    ] {
        let result = shell(input.as_bytes())
            .exec(&format!("colrm {args} < /input"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}: {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn discovers_colrm_and_runs_pipelines() {
    let mut shell = shell(b"");
    for command in ["command -v colrm", "which colrm", "type colrm"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stdout.contains("colrm"));
    }
    let result = shell.exec("printf 'abcdef\\n' | colrm 2 4").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "aef\n", "")
    );
}

#[test]
fn portable_widths_do_not_depend_on_locale() {
    let input = "a\u{ad}z\nabc\na\u{301}z\na界z\na\u{1fae8}z\n";
    for locale in ["C", "C.UTF-8", "en_US.UTF-8", "ja_JP.UTF-8", "POSIX"] {
        let result = shell(input.as_bytes())
            .exec(&format!("LC_ALL={locale} colrm 2 2 < /input"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "a\u{ad}\nac\na\u{301}\na z\naz\n", "")
        );
    }
}

#[test]
fn validates_operands_and_information_options() {
    for args in ["2 4 ignored 18446744073709551616", "+2 +4", "-- 2 4"] {
        let result = shell(b"abcdef\n")
            .exec(&format!("colrm {args} < /input"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "aef\n", "")
        );
    }
    for args in [
        "9007199254740993",
        "18446744073709551615",
        "+18446744073709551615",
    ] {
        let result = shell(b"abcdef\n")
            .exec(&format!("colrm {args} < /input"))
            .unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (0, "abcdef\n"));
    }
    for args in [
        "-1",
        "x",
        "1.5",
        "18446744073709551616",
        "''",
        "'+'",
        "0x10",
        "2e1",
        "'2 '",
        "2 x",
        "--bad --help",
        "-Zh",
        "--help=value",
        "-- --help",
        "-é",
    ] {
        let result = shell(b"unread")
            .exec(&format!("colrm {args} < /input"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, ""),
            "{args}: {result:?}"
        );
        assert!(result.stderr.starts_with("colrm:"), "{result:?}");
    }
    for (args, prefix) in [
        ("--help --bad", "Usage: colrm "),
        ("--version --help", "colrm (safe-bash"),
        ("-hV", "Usage: colrm "),
        ("-Vh", "colrm (safe-bash"),
        ("-hZ", "Usage: colrm "),
        ("-VZ", "colrm (safe-bash"),
        ("--he --bad", "Usage: colrm "),
        ("invalid --ver", "colrm (safe-bash"),
    ] {
        let result = shell(&[255])
            .exec(&format!("colrm {args} < /input"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert!(result.stdout.starts_with(prefix), "{args}: {result:?}");
    }
}

#[test]
fn accepts_only_leading_ascii_whitespace_in_columns() {
    // Recorded util-linux output; no host command is needed.
    for whitespace in [" ", "\t", "\n", "\u{b}", "\u{c}", "\r", " \t\n\u{b}\u{c}\r"] {
        for (args, expected) in [
            (format!("'{whitespace}2'"), "a\n"),
            (format!("'{whitespace}+2' '{whitespace}3'"), "adef\n"),
            (format!("2 '{whitespace}+3'"), "adef\n"),
            (format!("'{whitespace}0'"), "abcdef\n"),
            (format!("'{whitespace}+18446744073709551615'"), "abcdef\n"),
        ] {
            let result = shell(b"abcdef\n")
                .exec(&format!("colrm {args} < /input"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{args:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
        for operand in [
            whitespace.to_owned(),
            format!("{whitespace}+"),
            format!("2{whitespace}"),
            format!("+{whitespace}2"),
            format!("{whitespace}-2"),
            format!("{whitespace}18446744073709551616"),
        ] {
            for args in [format!("'{operand}'"), format!("2 '{operand}'")] {
                let result = shell(b"")
                    .exec_with_stream(
                        &format!("colrm {args}"),
                        std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
                            panic!("read before validating operands")
                        }),
                    )
                    .unwrap();
                assert_eq!(
                    (result.exit_code, result.stdout.as_str()),
                    (1, ""),
                    "{args:?}"
                );
                assert!(result
                    .stderr
                    .contains(&format!("invalid number '{operand}'")));
            }
        }
    }
    for operand in ["\u{a0}2", "\u{2003}2", "\u{feff}2"] {
        let result = shell(b"abcdef\n")
            .exec(&format!("colrm '{operand}' < /input"))
            .unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (1, ""));
    }
}

#[test]
fn preserves_binary_and_valid_prefix_before_malformed_utf8() {
    for args in ["", "0", "0 4"] {
        let result = shell(&[255, 0, 128, 10])
            .exec(&format!("colrm {args} < /input"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            [255, 0, 128, 10]
        );
    }
    for invalid in [
        vec![255],
        vec![0xc3, 0x28],
        vec![0xed, 0xa0, 0x80],
        vec![0xf4, 0x90, 0x80, 0x80],
        vec![0xe7, 0x95],
    ] {
        let mut input = "ab\né界z".as_bytes().to_vec();
        input.extend(invalid);
        let result = shell(&input).exec("colrm 2 < /input").unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, "a\né"),
            "{result:?}"
        );
        assert!(result.stderr.contains("UTF-8"));
    }
    let input = format!("{}é界z\na\tZ\n", "a".repeat(65535));
    let result = shell(input.as_bytes())
        .exec("colrm 65536 65538 < /input")
        .unwrap();
    assert_eq!(result.stdout, format!("{}z\na\tZ\n", "a".repeat(65535)));
    assert_eq!(result.exit_code, 0, "{result:?}");
}

#[test]
fn enforces_input_output_and_work_limits() {
    let mut shell = shell(b"abcdZ");
    for (limits, command, message) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "colrm 4 2 < /input",
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 4,
                ..Default::default()
            },
            "colrm 4 2 < /input",
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "colrm --help",
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        assert!(shell.exec(command).unwrap_err().contains(message));
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 4,
        ..Default::default()
    });
    let result = shell.exec("colrm < /input").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("file too large"), "{result:?}");
}

#[test]
fn streams_split_characters_and_stops_pulling_on_errors() {
    let mut shell = shell(b"");
    let chunks = "\u{feff}aé界\u{e080}z\na\tZ\n"
        .as_bytes()
        .iter()
        .map(|&byte| Ok(vec![byte]))
        .collect::<Vec<_>>();
    let result = shell
        .exec_with_stream("colrm 2 4", chunks.into_iter())
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
        "\u{feff}a\u{e080}z\na    Z\n".as_bytes()
    );
    let mut reads = 0;
    let result = shell
        .exec_with_stream(
            "colrm 2",
            std::iter::from_fn(move || {
                reads += 1;
                assert_eq!(reads, 1, "read past malformed UTF-8");
                Some(Ok(vec![97, 98, 255, 10]))
            }),
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (1, "a"));
    for command in ["colrm invalid", "colrm --help"] {
        let result = shell
            .exec_with_stream(
                command,
                std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
                    panic!("read before validating operands")
                }),
            )
            .unwrap();
        assert_eq!(result.exit_code, i32::from(command.ends_with("invalid")));
    }
    shell.set_limits(ShellLimits {
        max_input_bytes: 2,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream("colrm", [Ok(vec![97, 98]), Ok(vec![99])].into_iter())
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}
