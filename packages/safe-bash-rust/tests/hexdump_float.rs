use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn hexdump_floating_conversions_default_to_double() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded util-linux output for the little-endian double 1.5.
    for (conversion, expected) in [
        ("f", "1.500000\n"),
        ("e", "1.500000e+00\n"),
        ("E", "1.500000E+00\n"),
        ("g", "1.5\n"),
        ("G", "1.5\n"),
    ] {
        for (count, input) in [
            ("", "\\000\\000\\000\\000\\000\\000\\370\\077"),
            ("1/8 ", "\\000\\000\\000\\000\\000\\000\\370\\077"),
            ("1/4 ", "\\000\\000\\300\\077"),
        ] {
            let command = format!("printf '{input}' | hexdump -e '{count}\"%{conversion}\\n\"'");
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
}

#[test]
fn hexdump_float_respects_stream_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (output_limit, error) in [(9, None), (8, Some("maxOutputBytes"))] {
        shell.set_limits(ShellLimits {
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let chunks: Vec<_> = 1.5_f64
            .to_le_bytes()
            .chunks(3)
            .map(|chunk| Ok(chunk.to_vec()))
            .collect();
        let result = shell.exec_with_stream("hexdump -e '\"%f\\n\"'", chunks.into_iter());
        if let Some(error) = error {
            assert!(
                matches!(&result, Err(message) if message.contains(error)),
                "expected {error}: {result:?}"
            );
        } else {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "1.500000\n", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn hexdump_float_precision_and_byte_boundaries() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let double = "\\000\\000\\000\\000\\000\\000\\370\\077";
    for (input, options, expected) in [
        (double.into(), "-e '\"%+010.2f\\n\"'", "+000001.50\n"),
        (double.into(), "-e '\"%#.3g\\n\"'", "1.50\n"),
        (double.into(), "-e '\"%.0e\\n\"'", "2e+00\n"),
        (double.repeat(2), "-e '2 \"%g \" \"\\n\"'", "1.5 1.5\n"),
        (double.repeat(2), "-e '\"%g\\n\"'", "1.5\n*\n"),
        (double.repeat(2), "-v -e '\"%g\\n\"'", "1.5\n1.5\n"),
        (double.repeat(2), "-s 8 -n 8 -e '\"%g\\n\"'", "1.5\n"),
        (double.into(), "-n 0 -e '\"%g\\n\"'", ""),
        (double.into(), "-n 4 -e '\"%g\\n\"'", "0\n"),
        (String::new(), "-e '\"%g\\n\"'", ""),
        (
            format!("{double}\\002\\000\\000\\000"),
            "-e '\"%g %u\\n\"'",
            "1.5 2\n",
        ),
        (
            "\\001\\000\\000\\000\\002\\000\\000\\000".into(),
            "-e '\"%u\\n\"'",
            "1\n2\n",
        ),
        (
            "\\232\\231\\231\\231\\231\\231\\271\\077".into(),
            "-e '\"%.17g\\n\"'",
            "0.10000000000000001\n",
        ),
        (
            "\\000\\000\\000\\000\\000\\000\\000\\200".into(),
            "-e '\"%g\\n\"'",
            "-0\n",
        ),
        (
            "\\000\\000\\000\\000\\000\\000\\360\\177".into(),
            "-e '\"%G\\n\"'",
            "INF\n",
        ),
    ] {
        let command = format!("printf '{input}' | hexdump {options}");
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
    for format in ["%f", "\"%f", "\"%", "1/8"] {
        let result = shell.exec(&format!("hexdump -e '{format}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{format}: {result:?}");
        assert!(result.stdout.is_empty());
        assert_eq!(result.stderr, format!("hexdump: bad format: {format}\n"));
        assert!(!result.used_typescript_bridge);
    }
}
