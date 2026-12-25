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
fn od_format_prefixes_match_recorded_output() {
    let mut shell = shell();
    for options in ["--form=x1", "--form x1", "--f=x1", "--format=x1", "--ty=x1"] {
        let result = shell
            .exec_with_stream(&format!("od {options}"), [Ok(b"ABC".to_vec())].into_iter())
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "0000000 41 42 43\n0000003\n", ""),
            "{options}"
        );
        assert!(!result.used_typescript_bridge);
    }
    // Recorded GNU output, including duplicate squeezing and the partial last row.
    for (options, middle) in [
        ("--form=x1", "*\n"),
        ("--format=x1", "*\n"),
        (
            "-tx1 --out",
            "0000020 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41\n",
        ),
        (
            "-tx1 --o",
            "0000020 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41\n",
        ),
        (
            "-tx1 --output-duplicates",
            "0000020 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41\n",
        ),
    ] {
        let chunks: Vec<_> = [b'A'; 33]
            .chunks(5)
            .map(|chunk| Ok(chunk.to_vec()))
            .collect();
        let result = shell
            .exec_with_stream(&format!("od {options}"), chunks.into_iter())
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(
            result.stdout,
            format!(
                "0000000 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41 41\n{middle}0000040 41\n0000041\n"
            ),
            "{options}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn od_prefixes_preserve_required_and_optional_arguments() {
    let mut shell = shell();
    for (options, expected) in [
        ("--form=x1 --a=n --sk=1 --r=2 --w=1", " 42\n 43\n"),
        ("--form x1 --a n --sk 1 --r 2 --w=1", " 42\n 43\n"),
        ("--form=x2 --a=n --e=big --r=2", " 4142\n"),
        ("--form=x2 --a=n --e little --r=2", " 4241\n"),
        ("--str=2 --a=n", "ABC\n"),
        ("--str --a=n", "ABC\n"),
    ] {
        let result = shell
            .exec(&format!("printf 'ABC\\0' | od {options}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{options}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(
        shell
            .exec("printf 'ABC\\0' >3; printf ABC >4; printf ABC >./--form=x1")
            .unwrap()
            .exit_code,
        0
    );
    for command in [
        "od --w --form=x1 4",
        "od --str 3",
        "od --form=x1 -- --form=x1",
    ] {
        let result = shell.exec(command).unwrap();
        let expected = if command.contains("--str") {
            "0000000 ABC\n"
        } else {
            "0000000 41 42 43\n0000003\n"
        };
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

#[test]
fn od_rejects_ambiguous_and_invalid_prefixes_before_reading() {
    let mut shell = shell();
    for (options, error) in [
        ("--s", "ambiguous"),
        ("--s=1", "ambiguous"),
        ("--t=x1", "ambiguous"),
        ("--form", "requires an argument"),
        ("--format", "requires an argument"),
        ("--a", "requires an argument"),
        ("--sk", "requires an argument"),
        ("--r", "requires an argument"),
        ("--ty", "requires an argument"),
        ("--e", "requires an argument"),
        ("--out=yes", "does not take an argument"),
        ("--out=", "does not take an argument"),
        ("--output-duplicates=yes", "does not take an argument"),
        ("--he=yes", "does not take an argument"),
        ("--ver=yes", "does not take an argument"),
        ("--form=", "empty output type"),
        ("--form=bad", "unsupported type"),
        ("--form --out", "unsupported type"),
        ("--r=", "invalid"),
        ("--w=0", "width must be positive"),
        ("--str=0", "minimum string length must be positive"),
        ("--e=middle", "endian must be little or big"),
        ("--a=q", "address radix must be"),
        ("--formatting=x1", "unrecognized option"),
        ("--outputs", "unrecognized option"),
        ("--=x1", "unrecognized option"),
    ] {
        let input = std::iter::once_with(move || panic!("od read input for {options}"));
        let result = shell
            .exec_with_stream(&format!("od {options}"), input)
            .unwrap();
        assert_eq!(result.exit_code, 2, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(result.stderr.contains(error), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn od_information_prefixes_do_not_read_input() {
    let mut shell = shell();
    for (option, expected) in [("--he", "Usage: od"), ("--ver", "od (safe-bash")] {
        let input = std::iter::once_with(|| panic!("od read input for information"));
        let result = shell
            .exec_with_stream(&format!("od {option}"), input)
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert!(result.stdout.starts_with(expected), "{option}: {result:?}");
        assert_eq!(result.stderr, "", "{option}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn od_prefixes_keep_streaming_bounds() {
    let mut shell = shell();
    for (input_limit, output_limit, error) in [
        (3, 10, None),
        (2, 10, Some("maxInputBytes")),
        (3, 9, Some("maxOutputBytes")),
    ] {
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let input = [Ok(b"A".to_vec()), Ok(b"BC".to_vec())]
            .into_iter()
            .chain(std::iter::once_with(|| panic!("od read past --r=3")));
        let result = shell.exec_with_stream("od --form=x1 --a=n --r=3 --out", input);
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
                (0, " 41 42 43\n", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
