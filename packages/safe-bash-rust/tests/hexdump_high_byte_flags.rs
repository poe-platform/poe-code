use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn hexdump_high_bytes_use_hexadecimal_flags_and_precision() {
    // Recorded util-linux hexdump 2.39.3 output for the minimized regressions.
    let cases = [
        (r"\200A\n", r#"4/1 "%#.4_u " "\n""#, "0x0080 A lf \n"),
        (r"\200\000", r#"1/1 "%#.4_u""#, "0x0080nul"),
        (r"\200\377", r#"1/1 "%_u|""#, "80|ff|"),
        (r"\200\377", r#"1/1 "%#_u|""#, "0x80|0xff|"),
        (r"\200\377", r#"1/1 "%.4_u|""#, "0080|00ff|"),
        (r"\200\377", r#"1/1 "%#08_u|""#, "0x000080|0x0000ff|"),
        (r"\200\377", r#"1/1 "%#08.4_u|""#, "  0x0080|  0x00ff|"),
        (r"\200\377", r#"1/1 "%#-8.4_u|""#, "0x0080  |0x00ff  |"),
        (r"\200\377", r#"1/1 "%+ _u|""#, "80|ff|"),
        (r"\200\377", r#"1/1 "%.0_u|""#, "80|ff|"),
        (r"\000A\n\177", r#"1/1 "%#.4_u|""#, "nul|A|lf|del|"),
        ("", r#"1/1 "%#.4_u""#, ""),
    ];
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, format, expected) in cases {
        let command = format!("LC_ALL=C; printf '{input}' | hexdump -v -e '{format}'");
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
fn hexdump_high_byte_streams_respect_output_limits() {
    for (output_limit, error) in [(12, None), (11, Some("maxOutputBytes"))] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            r#"hexdump -v -e '1/1 "%#.4_u"'"#,
            [Ok(vec![0x80]), Ok(vec![0xff])].into_iter(),
        );
        if let Some(error) = error {
            let actual = result.expect_err(error);
            assert!(actual.contains(error), "{actual}");
        } else {
            let output = result.unwrap();
            assert_eq!(
                (
                    output.exit_code,
                    output.stdout.as_str(),
                    output.stderr.as_str()
                ),
                (0, "0x00800x00ff", "")
            );
            assert!(!output.used_typescript_bridge);
        }
    }
}
