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

// Recorded GNU binutils 2.44 behavior in LC_ALL=C: strtoul(..., 0),
// with lengths in 1..UINT_MAX. No host strings executable is needed.
#[test]
fn explicit_minimum_lengths_use_base_zero_and_consume_the_whole_argument() {
    for (minimum, expected) in [
        ("1", "AB\nABC\nABCDE\n"),
        ("3", "ABC\nABCDE\n"),
        ("0x3", "ABC\nABCDE\n"),
        ("0X3", "ABC\nABCDE\n"),
        ("03", "ABC\nABCDE\n"),
        ("+03", "ABC\nABCDE\n"),
        (" 3", "ABC\nABCDE\n"),
        (" \t\n\r\u{b}\u{c}+0x3", "ABC\nABCDE\n"),
        ("4294967294", ""),
        ("0xfffffffe", ""),
        ("037777777776", ""),
    ] {
        for option in ["-n ", "-n", "--bytes ", "--bytes=", "-an ", "-an"] {
            let command = format!("LC_ALL=C TZ=UTC strings {option}'{minimum}'");
            let result = shell()
                .exec_with_stream(&command, [Ok(b"AB\0ABC\0ABCDE\0".to_vec())].into_iter())
                .unwrap();
            assert_eq!(result.exit_code, 0, "{command:?}: {result:?}");
            assert_eq!(result.stdout, expected, "{command:?}");
            assert_eq!(result.stderr, "", "{command:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn invalid_minimum_lengths_fail_in_every_explicit_option_form() {
    for minimum in [
        "0",
        "0x0",
        "4294967295",
        "4294967296",
        "0xffffffff",
        "0x100000000",
        "037777777777",
        "040000000000",
        "18446744073709551616",
        "-1",
        "08",
        "0b10",
        "0o10",
        "0x",
        "0x+3",
        "++3",
        "1x",
        "1 ",
        "1\n",
        "",
        "+",
        "\u{a0}3",
    ] {
        for option in ["-n ", "--bytes ", "--bytes=", "-an "] {
            let command = format!("strings {option}'{minimum}'");
            let result = shell()
                .exec_with_stream(&command, [Ok(b"AB\0ABC\0ABCDE\0".to_vec())].into_iter())
                .unwrap();
            assert_eq!(result.exit_code, 1, "{command:?}: {result:?}");
            assert_eq!(result.stdout, "", "{command:?}");
            assert_eq!(
                result.stderr,
                format!("strings: invalid number '{minimum}'\n"),
                "{command:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn octal_lengths_filter_consistently_in_attached_grouped_and_legacy_options() {
    for options in ["-n010", "-an010", "--bytes=010", "-010", "-n16 -n010"] {
        let result = shell()
            .exec_with_stream(
                &format!("strings {options}"),
                [Ok(b"seven77\0eight888\0ten0000000\0".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, "eight888\nten0000000\n", "{options}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    for options in ["-08", "-0", "-4294967295", "-n08", "-an08", "-n08 -n8"] {
        let result = shell().exec(&format!("strings {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("invalid number"));
    }
}

#[test]
fn minimum_lengths_keep_chunked_input_and_output_bounded() {
    let input = b"AB\0ABC\0ABCDE\0";
    for (minimum, max_input_bytes, max_output_bytes, expected, error) in [
        ("0x3", input.len(), 10, "ABC\nABCDE\n", None),
        ("0x3", input.len(), 9, "", Some("maxOutputBytes")),
        ("4294967294", input.len(), 1, "", None),
        ("4294967294", input.len() - 1, 1, "", Some("maxInputBytes")),
    ] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes,
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            &format!("strings -n {minimum}"),
            input.chunks(1).map(|chunk| Ok(chunk.to_vec())),
        );
        if let Some(error) = error {
            let actual = result.unwrap_err();
            assert!(actual.contains(error), "{minimum}: {actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{minimum}: {result:?}");
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
