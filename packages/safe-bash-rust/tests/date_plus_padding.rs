use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_plus_padding_matches_recorded_gnu_output_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils output; reference tools are never run by this test.
    for (date, format, expected) in [
        ("@0", ".%+4C.|.%4C.", ".+019.|.0019."),
        ("@0", "%C|%+C|%+1C|%+2C|%+3C", "19|19|19|19|+19"),
        (
            "@0",
            "%+_4C|%_+4C|%+04C|%0+4C|%+-4C|%-+4C",
            "  19|+019|0019|+019|19|+019",
        ),
        (
            "2001-01-01",
            "%Y|%+Y|%+4Y|%+5Y|%+13Y|%13Y",
            "2001|2001|2001|+2001|+000000002001|0000000002001",
        ),
        ("@0", "%G|%+G|%+5G", "1970|1970|+1970"),
        ("@0", "%+4EC|%+13EY", "0019|0000000001970"),
        (
            "@253402300800",
            "%C|%+C|%+2C|%Y|%+Y|%+4Y|%+G",
            "100|+100|+100|10000|+10000|+10000|9999",
        ),
        ("@-62198755200", "%+Y|%+5Y|%+5G", "-001|-0001|-0002"),
        ("@0", "%+d|%+4d|%+4s", "01|0001|0000"),
        ("@0", "%+F|%+12F", "1970-01-01|+01970-01-01"),
        ("@253402300800", "%+F|%+12F", "+10000-01-01|+10000-01-01"),
        ("0001-01-01", "%+F|%+11F", "1-01-01|+0001-01-01"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -d '{date}' '+{format}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{date} {format}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{date} {format}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn plus_padding_retains_output_memory_and_cancellation_limits() {
    use safe_bash_rust::commands::coreutils::try_run_coreutil;
    use safe_bash_rust::{ExecutionBudget, ShellLimits};

    let fs = MemoryVfs::new().fuse();
    for directive in ["C", "Y", "G", "F"] {
        let args = [
            "-u".into(),
            "-d".into(),
            "@0".into(),
            format!("+%+4096{directive}"),
        ];
        for (output, memory, cancelled, error) in [
            (4096, 8192, false, "maxOutputBytes"),
            (8192, 1024, false, "Memory budget exceeded"),
            (8192, 8192, true, "cancelled"),
            (4097, 8192, false, ""),
        ] {
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_output_bytes: output,
                    max_memory_bytes: memory,
                    ..Default::default()
                },
                None,
            );
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result =
                try_run_coreutil("date", &args, "", "/", &Default::default(), &fs, &budget)
                    .unwrap();
            if error.is_empty() {
                assert_eq!(result.exit_code, 0, "{directive}: {result:?}");
                assert_eq!(result.stdout.len(), 4097);
                assert!(result.stdout.starts_with("+0"));
                assert!(result.stdout.ends_with('\n'));
                assert_eq!(result.stderr, "");
            } else {
                assert_eq!(result.exit_code, 1, "{directive}: {result:?}");
                assert!(result.stderr.contains(error), "{directive}: {result:?}");
                assert_eq!(result.stdout, "");
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
