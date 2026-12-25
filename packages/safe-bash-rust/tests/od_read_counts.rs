use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn od_accepts_unsigned_64_bit_read_counts() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 3,
        max_output_bytes: 1024,
        ..Default::default()
    });
    // Recorded GNU od output for ABC, including counts beyond the JS safe integer range.
    for count in [
        "3",
        "9007199254740991",
        "9007199254740992",
        "9007199254740993",
        "9223372036854775807",
        "9223372036854775808",
        "18446744073709551615",
        "0xffffffffffffffff",
        "01777777777777777777777",
        "18014398509481983KiB",
    ] {
        for flag in ["-N", "-N ", "--read-bytes=", "--read-bytes "] {
            let options = format!("{flag}{count}");
            let input = [Ok(b"A".to_vec()), Ok(b"BC".to_vec())].into_iter();
            let result = shell
                .exec_with_stream(&format!("od -An -tx1 {options}"), input)
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options}: {result:?}");
            assert_eq!(result.stdout, " 41 42 43\n", "{options}");
            assert_eq!(result.stderr, "", "{options}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn od_rejects_invalid_and_overflowing_counts_before_reading_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (count, error) in [
        ("18446744073709551616", "number out of range"),
        ("0x10000000000000000", "number out of range"),
        ("02000000000000000000000", "number out of range"),
        ("18014398509481984KiB", "number out of range"),
        ("18446744073709551615b", "number out of range"),
        ("-1", "invalid number"),
        ("1.5", "invalid number"),
        ("08", "invalid number"),
        ("0x", "invalid number"),
    ] {
        for flag in ["-N", "-N ", "--read-bytes=", "--read-bytes "] {
            let options = format!("{flag}{count}");
            let input = std::iter::once_with(|| panic!("od read input for an invalid count"));
            let result = shell
                .exec_with_stream(&format!("od -An -tx1 {options}"), input)
                .unwrap();
            assert_eq!(result.exit_code, 2, "{options}: {result:?}");
            assert_eq!(result.stdout, "", "{options}");
            assert_eq!(
                result.stderr,
                format!("od: {error} '{count}'\n"),
                "{options}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn od_read_counts_preserve_streaming_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (count, input_limit, output_limit, error) in [
        ("0", 0, 0, None),
        ("3", 3, 10, None),
        ("18446744073709551615", 3, 10, None),
        ("18446744073709551615", 2, 10, Some("maxInputBytes")),
        ("18446744073709551615", 3, 9, Some("maxOutputBytes")),
    ] {
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let input = [Ok(b"A".to_vec()), Ok(b"BC".to_vec())]
            .into_iter()
            .inspect(move |_| assert_ne!(count, "0", "od read input for -N0"))
            .chain(std::iter::from_fn(move || {
                assert_ne!(count, "3", "od read past -N3");
                None
            }));
        let result = shell.exec_with_stream(&format!("od -An -tx1 -N{count}"), input);
        if let Some(error) = error {
            assert!(
                matches!(&result, Err(message) if message.contains(error)),
                "{error}: {result:?}"
            );
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{count}: {result:?}");
            assert_eq!(result.stdout, if count == "0" { "" } else { " 41 42 43\n" });
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
