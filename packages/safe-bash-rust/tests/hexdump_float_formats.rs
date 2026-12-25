use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn general_format_preserves_partial_subnormal_and_large_inputs() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded util-linux hexdump output; no host commands are run by this test.
    for (input, expected) in [
        (r"\200A\n", "3.3208e-318\n"),
        (r"\000\007\010\011\012\015\033\177", "1.8551e+304\n"),
        (
            r"\001\002\003\004\005\006\007\010\011\012\013\014\015\016\017\020\021",
            "5.4476e-270\n2.5004e-231\n8.3991e-323\n",
        ),
    ] {
        let command = format!(r#"printf '{input}' | hexdump -e '1/8 "%.5g\n"'"#);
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
fn floating_formats_preserve_streaming_limits_and_single_precision_decoding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let input = 1.5_f32.to_le_bytes();
    let result = shell
        .exec_with_stream(
            r#"hexdump -e '1/4 "%.2e\n"'"#,
            input.into_iter().map(|byte| Ok(vec![byte])),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "1.50e+00\n");
    assert!(!result.used_typescript_bridge);

    shell.set_limits(ShellLimits {
        max_output_bytes: 8,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(
            r#"hexdump -e '1/4 "%.2e\n"'"#,
            std::iter::once(Ok(input.to_vec())),
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}

#[test]
fn floating_formats_honor_precision_sign_case_and_padding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (value, format, expected) in [
        (1.5_f64, "%e", "1.500000e+00"),
        (1.5, "%.2E", "1.50E+00"),
        (1.5, "%g", "1.5"),
        (1.5, "%G", "1.5"),
        (1.5, "%+012.2e", "+0001.50e+00"),
        (-1.5, "%012.2e", "-0001.50e+00"),
        (1.5, "% 12.2E", "    1.50E+00"),
        (1.5, "%-012.2e", "1.50e+00    "),
        (1.5, "%+ .1f", "+1.5"),
        (1.5, "%08.1f", "000001.5"),
        (1.5, "%#.0f", "2."),
        (1.5, "%#.0e", "2.e+00"),
        (1.5, "%#.4g", "1.500"),
        (1.0, "%#.0g", "1."),
        (0.0, "%g", "0"),
        (-0.0, "%g", "-0"),
        (-0.0, "%010.1e", "-000.0e+00"),
        (12.5, "%.0g", "1e+01"),
        (12.5, "%.2g", "12"),
        (13.5, "%.2g", "14"),
        (9999.0, "%.3g", "1e+04"),
        (999.5, "%.3g", "1e+03"),
        (999.5, "%#.3g", "1.e+03"),
        (0.00009999, "%.3g", "0.0001"),
        (0.00001, "%.3g", "1e-05"),
        (100000.0, "%.5G", "1E+05"),
        (f64::from_bits(1), "%.5g", "4.9407e-324"),
        (f64::MAX, "%.5g", "1.7977e+308"),
        (f64::INFINITY, "%+08E", "    +INF"),
        (f64::NEG_INFINITY, "%08g", "    -inf"),
        (f64::NAN, "%+08g", "    +nan"),
        (-f64::NAN, "%-8G", "-NAN    "),
    ] {
        let input: String = value
            .to_le_bytes()
            .iter()
            .map(|byte| format!("\\{byte:03o}"))
            .collect();
        let command = format!(r#"printf '{input}' | hexdump -e '1/8 "{format}\n"'"#);
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"), "{value}: {format}");
        assert!(result.stderr.is_empty(), "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
}
