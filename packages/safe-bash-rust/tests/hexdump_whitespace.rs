use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn repeated_units_suppress_only_the_final_whitespace_byte() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded util-linux output, including padding for incomplete blocks.
    for (input, expected) in [
        (r"\200A\n", "80 \t41 \t0a \t   \n"),
        (
            r"\000\007\010\011\012\015\033\177",
            "00 \t07 \t08 \t09 \n0a \t0d \t1b \t7f \n",
        ),
        (
            r"\001\002\003\004\005\006\007\010\011\012\013\014\015\016\017\020\021",
            "01 \t02 \t03 \t04 \n05 \t06 \t07 \t08 \n09 \t0a \t0b \t0c \n0d \t0e \t0f \t10 \n11 \t   \t   \t   \n",
        ),
    ] {
        let command = format!(r#"printf '{input}' | hexdump -e '4/1 "%02x \t" "\n"'"#);
        let result = shell.exec(&command).unwrap();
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
fn trailing_literals_keep_whitespace_outside_the_last_repetition() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (format, expected) in [
        (r#"2/1 "%02x  ""#, "41  42 "),
        (r#"2/1 "%02x\t ""#, "41\t 42\t"),
        (r#"2/1 "%02x ""#, "41 42"),
        (r#"2/1 "%02x""#, "4142"),
        (r#"2/1 "%02x \t!""#, "41 \t!42 \t!"),
        (r#"1/1 "%02x \t""#, "41 \t42 \t"),
    ] {
        let command = format!("printf AB | hexdump -e '{format}'");
        let result = shell.exec(&command).unwrap();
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
fn custom_format_preserves_bounded_streaming_controls() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 3,
        ..Default::default()
    });
    let command = r#"head -c3 | hexdump -e '4/1 "%02x \t" "\n"'"#;
    let result = shell
        .exec_with_stream(command, [Ok(vec![0x80]), Ok(b"A\n".to_vec())].into_iter())
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "80 \t41 \t0a \t   \n", "")
    );
    assert!(!result.used_typescript_bridge);
    let error = shell
        .exec_with_stream(command, [Ok(vec![0x80]), Ok(b"AB\n".to_vec())].into_iter())
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}
