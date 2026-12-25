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
fn strings_minimum_accepts_separated_attached_and_clustered_arguments() {
    let mut shell = shell();
    // Recorded GNU od output; no host binary is needed for these fixtures.
    for (input, expected) in [
        (b"ABC\0XY\0".as_slice(), "0000000 ABC\n"),
        (
            b"ab\0ABC\0long text\n\0end\xffX\0tail".as_slice(),
            "0000003 ABC\n",
        ),
    ] {
        for args in ["-S 3", "-S3", "-vS 3", "-vS3", "--strings=3"] {
            let result = shell
                .exec_with_stream(
                    &format!("LC_ALL=C TZ=UTC od {args}"),
                    [Ok(input.to_vec())].into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {result:?}");
            assert_eq!(result.stdout, expected, "{args}");
            assert_eq!(result.stderr, "", "{args}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn separated_minimum_controls_length_and_preserves_file_operands() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("printf 'ABC\\0ABCD\\0' > /input")
            .unwrap()
            .exit_code,
        0
    );
    for args in ["-S 4", "-S4", "-S 3 -S 4", "-S 4 --"] {
        let result = shell.exec(&format!("od {args} /input")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, "0000004 ABCD\n", "{args}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn long_strings_keeps_its_optional_attached_argument() {
    let mut shell = shell();
    assert_eq!(shell.exec("printf 'ABC\\0' > 4").unwrap().exit_code, 0);
    for (args, expected) in [("--strings 4", "0000000 ABC\n"), ("--strings=4 4", "")] {
        let result = shell.exec(&format!("od {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn short_strings_requires_a_positive_numeric_argument() {
    let mut shell = shell();
    for (args, diagnostic) in [
        ("-S", "option '-S' requires an argument"),
        ("-vS", "option '-S' requires an argument"),
        ("-S 0", "minimum string length must be positive"),
        ("-S0", "minimum string length must be positive"),
        ("--strings=0", "minimum string length must be positive"),
        ("-S ''", "invalid number ''"),
        ("-S -1", "invalid number '-1'"),
        ("-S abc", "invalid number 'abc'"),
        ("-S 3K", "invalid number '3K'"),
        ("-S --", "invalid number '--'"),
        (
            "-S 18446744073709551616",
            "number out of range '18446744073709551616'",
        ),
    ] {
        let result = shell.exec(&format!("od {args}")).unwrap();
        assert_eq!(result.exit_code, 2, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(result.stderr, format!("od: {diagnostic}\n"), "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn separated_minimum_preserves_bounded_streaming() {
    let mut shell = shell();
    let result = shell
        .exec_with_stream(
            "od -S 3 -j2 -N4",
            [
                Ok(b"xxA".to_vec()),
                Ok(b"BC\0".to_vec()),
                Err("must not read beyond count".into()),
            ]
            .into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "0000002 ABC\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    shell.set_limits(ShellLimits {
        max_input_bytes: 2,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(
            "od -S 3",
            [Ok(b"A".to_vec()), Ok(b"BC\0".to_vec())].into_iter(),
        )
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}
