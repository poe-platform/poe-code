use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_fractional_relative_seconds() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The first case is recorded GNU coreutils 9.7 date/ns-relative output.
    for (relative, expected) in [
        (
            "+961062237.987654321 sec",
            "2000-06-15T09:43:58,111111021+00:00",
        ),
        (
            "+0.876543301 seconds",
            "1970-01-01T00:00:01,000000001+00:00",
        ),
        ("-0.123456701 second", "1969-12-31T23:59:59,999999999+00:00"),
        (
            "+0.123456701 sec ago",
            "1969-12-31T23:59:59,999999999+00:00",
        ),
        (
            "-0.876543301 secs ago",
            "1970-01-01T00:00:01,000000001+00:00",
        ),
        (
            "+ 0,876543301 SECOND",
            "1970-01-01T00:00:01,000000001+00:00",
        ),
        (
            "- 0.123456701 seconds",
            "1969-12-31T23:59:59,999999999+00:00",
        ),
        ("1 seconds", "1970-01-01T00:00:01,123456700+00:00"),
        ("0.0000000009 sec", "1970-01-01T00:00:00,123456700+00:00"),
        ("-0.0000000009 sec", "1970-01-01T00:00:00,123456699+00:00"),
        (
            "-0.0000000009 sec ago",
            "1970-01-01T00:00:00,123456701+00:00",
        ),
    ] {
        let command = format!(
            "LC_ALL=C TZ=UTC0 date --iso=ns '-d1970-01-01 00:00:00.1234567 UTC {relative}'"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn date_rejects_invalid_fractional_relative_seconds() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for relative in [
        "1.5 minutes",
        "1.0 days",
        ".5 sec",
        "1. sec",
        "1e2 sec",
        "1.2.3 sec",
        "1.5 sec junk",
        "999999999999999999999999.1 sec",
        "9223372036854775807.999999999 seconds",
    ] {
        let result = shell
            .exec(&format!(
                "TZ=UTC0 date '-d1970-01-01 00:00:00.1234567 UTC {relative}' +%s"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{relative}: {result:?}");
        assert_eq!(result.stdout, "", "{relative}");
        assert!(!result.stderr.is_empty(), "{relative}");
        assert!(!result.used_typescript_bridge);
    }
}
