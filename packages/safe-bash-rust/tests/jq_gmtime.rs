use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn assert_gmtime(input: &str, filter: &str, expected: &str) {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            &format!("jq -c '{filter}'"),
            ExecOptions {
                stdin: Some(input.into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{input} | {filter}: {result:?}");
    assert_eq!(result.stdout, expected, "{input} | {filter}");
    assert_eq!(result.stderr, "", "{input} | {filter}");
    assert!(!result.used_typescript_bridge);
}

// Recorded with jq 1.8.2, LC_ALL=C and TZ=UTC. Tests use only the Rust runtime.
#[test]
fn gmtime_preserves_fractional_seconds() {
    assert_gmtime("0.25", "gmtime[5]", "0.25\n");
    for (input, expected) in [
        ("0.25", "[1970,0,1,0,0,0.25,4,0]\n"),
        ("59.75", "[1970,0,1,0,0,59.75,4,0]\n"),
        ("60.25", "[1970,0,1,0,1,0.25,4,0]\n"),
        ("1709251199.75", "[2024,1,29,23,59,59.75,4,59]\n"),
    ] {
        assert_gmtime(input, "gmtime", expected);
    }
}

#[test]
fn gmtime_negative_fractions_match_jq_calendar_fields() {
    // jq truncates the calendar timestamp toward zero and adds n - floor(n)
    // to its seconds field, including at minute and day boundaries.
    for (input, expected) in [
        ("-0.25", "[1970,0,1,0,0,0.75,4,0]\n"),
        ("-1.25", "[1969,11,31,23,59,59.75,3,364]\n"),
        ("-60.25", "[1969,11,31,23,59,0.75,3,364]\n"),
        ("-86400.25", "[1969,11,31,0,0,0.75,3,364]\n"),
    ] {
        assert_gmtime(input, "gmtime", expected);
    }
}

#[test]
fn gmtime_integer_timestamps_keep_calendar_fields() {
    for (input, expected) in [
        ("0", "[1970,0,1,0,0,0,4,0]\n"),
        ("1", "[1970,0,1,0,0,1,4,0]\n"),
        ("-1", "[1969,11,31,23,59,59,3,364]\n"),
    ] {
        assert_gmtime(input, "gmtime", expected);
    }
}
