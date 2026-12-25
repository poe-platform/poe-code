use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn traditional_offsets_and_labels_match_recorded_gnu_output() {
    let mut shell = shell();
    let setup = shell
        .exec(r"printf '\000\001\002\003\004\005\006\007\010\011\012\013\014\015\016\017\020\021\022\023' >input")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
    // Recorded GNU od output. Run through the native route with split stdin.
    for (operands, expected) in [
        (
            "3 10",
            "0000003 (0000010) 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 10 11 12\n0000023 (0000030) 13\n0000024 (0000031)\n",
        ),
        (
            "0 0",
            "0000000 (0000000) 00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f\n0000020 (0000020) 10 11 12 13\n0000024 (0000024)\n",
        ),
        (
            "3",
            "0000003 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 10 11 12\n0000023 13\n0000024\n",
        ),
    ] {
        for file in ["", "-", "input"] {
            let command = format!("od -tx1 --traditional {file} {operands}");
            let result = shell
                .exec_with_stream(&command, (0..20).map(|byte| Ok(vec![byte])))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn traditional_numbers_have_their_own_radix_and_block_suffix_rules() {
    let mut shell = shell();
    for offset in ["10", "+10", "8.", "0x8", "0X8"] {
        for label in ["20", "+20", "16.", "0x10", "0X10"] {
            let command = format!("od --traditional -tx1 -j1 -N2 {offset} {label}");
            let result = shell
                .exec_with_stream(&command, [Ok(b"abcdefghij".to_vec())].into_iter())
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "0000010 (0000020) 69 6a\n0000012 (0000022)\n", ""),
                "{command}"
            );
        }
    }
    for offset in ["1b", "+1b", "1.b", "512.", "1000"] {
        let command = format!("od --traditional -tx1 {offset} 0xb");
        let result = shell
            .exec_with_stream(
                &command,
                [Ok(("x".repeat(512) + "a").into_bytes())].into_iter(),
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "0001000 (0000013) 61\n0001001 (0000014)\n", ""),
            "{command}"
        );
    }
}

#[test]
fn traditional_labels_follow_address_modes_formats_and_string_starts() {
    let mut shell = shell();
    for (options, expected) in [
        ("-Ad", "0000002 (0000512) 63 64\n0000004 (0000514)\n"),
        ("-Ax", "000002 (000200) 63 64\n000004 (000202)\n"),
        ("-An", "(0000002) 63 64\n(0000004)\n"),
        ("-N0", "0000002 (0001000)\n"),
        (
            "-t o1",
            "0000002 (0001000)  63  64\n                  143 144\n0000004 (0001002)\n",
        ),
    ] {
        let command = format!("od --traditional -tx1 {options} - 2 1b");
        let result = shell
            .exec_with_stream(&command, [Ok(b"abcd".to_vec())].into_iter())
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
    }
    for (command, input, expected) in [
        (
            "od --traditional -tx1 -w2 0 0",
            "aaaaaa",
            "0000000 (0000000) 61 61\n*\n0000006 (0000006)\n",
        ),
        (
            "od --traditional -S3 2 20",
            "xxabc\0def\0",
            "0000002 (0000020) abc\n0000006 (0000024) def\n",
        ),
    ] {
        let result = shell
            .exec_with_stream(command, [Ok(input.as_bytes().to_vec())].into_iter())
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
    }
}

#[test]
fn modern_options_and_invalid_offsets_preserve_filename_operands() {
    let mut shell = shell();
    let setup = shell
        .exec("for f in input 2 4 8 +1 +8 0xno; do printf ab >$f; done")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
    for args in [
        "2",
        "input 8",
        "input 0xno",
        "input 2 4",
        "-tc input 2",
        "-j0 input 2",
        "-N2 +1",
        "-An +1",
        "-tx1 +1",
        "-v +1",
        "-w2 +1",
        "-S3 +1",
        "--endian=big +1",
        "--width=2 +1",
        "--traditional +8",
    ] {
        let explicit_files = args
            .split_whitespace()
            .map(|arg| {
                if arg.starts_with('-') {
                    arg.to_string()
                } else {
                    format!("./{arg}")
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        let expected = shell.exec(&format!("od {explicit_files}")).unwrap();
        let result = shell.exec(&format!("od {args}")).unwrap();
        assert_eq!(expected.exit_code, 0, "{args}: {}", expected.stderr);
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (expected.exit_code, expected.stdout, expected.stderr),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
    for args in ["+2", "-c +2", "-- +2", "--traditional 2"] {
        let result = shell
            .exec_with_stream(&format!("od {args}"), [Ok(b"abcd".to_vec())].into_iter())
            .unwrap();
        let options = if args.contains("-c") { "-c" } else { "" };
        let expected = shell
            .exec_with_stream(
                &format!("od {options} -j2"),
                [Ok(b"abcd".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (expected.exit_code, expected.stdout, expected.stderr),
            "{args}"
        );
    }
}

#[test]
fn traditional_overflow_is_rejected_before_reading_input() {
    let mut shell = shell();
    for operands in [
        "18446744073709551616.",
        "0 18446744073709551616.",
        "18446744073709551616. 0",
        "36028797018963968.b",
    ] {
        let command = format!("od --traditional -tx1 {operands}");
        let result = shell
            .exec_with_stream(
                &command,
                std::iter::once_with(|| panic!("invalid offset read stdin")),
            )
            .unwrap();
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.starts_with("od: number out of range '"),
            "{}",
            result.stderr
        );
    }
}

#[test]
fn traditional_mode_rejects_extra_files_and_reports_past_eof_offsets() {
    let mut shell = shell();
    for args in ["input 8", "input 2 bad", "input 2 4 8"] {
        let result = shell
            .exec_with_stream(
                &format!("od --traditional {args}"),
                std::iter::once_with(|| panic!("invalid operands read stdin")),
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (2, "", "od: compatibility mode supports at most one file\n"),
            "{args}"
        );
    }
    let result = shell.exec("od --traditional=1").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(
        result.stderr,
        "od: option '--traditional' does not take an argument\n"
    );
    let result = shell.exec("printf ab | od --trad -tx1 3 10").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (1, "", "od: cannot skip past end of input\n")
    );
    let result = shell.exec("printf ab | od --trad -tx1 2 10").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "0000002 (0000010)\n", "")
    );
}

#[test]
fn traditional_offsets_keep_streaming_limits_and_stop_at_read_count() {
    let mut shell = shell();
    let expected = "0000002 (0000010) 63 64\n0000004 (0000012)\n";
    for (input_limit, output_limit, error) in [
        (4, expected.len(), None),
        (3, expected.len(), Some("maxInputBytes")),
        (4, expected.len() - 1, Some("maxOutputBytes")),
    ] {
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let input = [Ok(b"ab".to_vec()), Ok(b"cd".to_vec())]
            .into_iter()
            .chain(std::iter::once_with(|| panic!("od read beyond -N2")));
        let result = shell.exec_with_stream("od --traditional -tx1 -N2 2 10", input);
        if let Some(error) = error {
            assert!(
                matches!(&result, Err(message) if message.contains(error)),
                "{error}: {result:?}"
            );
        } else {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
