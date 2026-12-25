use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_parses_standalone_month_names_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils outputs; no reference process is needed.
    for (input, zone, expected) in [
        ("Nov 10 1996", "UTC0", "1996-11-10 00:00:00 +0000"),
        ("10 Nov 1996", "UTC0", "1996-11-10 00:00:00 +0000"),
        ("November 10 1996", "UTC0", "1996-11-10 00:00:00 +0000"),
        ("10 November 1996", "UTC0", "1996-11-10 00:00:00 +0000"),
        (
            "  nOvEmBeR  10\t1996  ",
            "UTC0",
            "1996-11-10 00:00:00 +0000",
        ),
        ("Feb 29 2000", "UTC0", "2000-02-29 00:00:00 +0000"),
        ("29 February 2000", "UTC0", "2000-02-29 00:00:00 +0000"),
        ("1996-11-10", "UTC0", "1996-11-10 00:00:00 +0000"),
        ("Nov-10-1996", "UTC0", "1996-11-10 00:00:00 +0000"),
        (
            "10 Nov 1996 00:00:00 +0000",
            "UTC0",
            "1996-11-10 00:00:00 +0000",
        ),
        (
            "Nov 10 1996",
            "America/New_York",
            "1996-11-10 00:00:00 -0500",
        ),
        (
            "10 July 1996",
            "America/New_York",
            "1996-07-10 00:00:00 -0400",
        ),
    ] {
        let command = format!("LC_ALL=C TZ={zone} date -d '{input}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn date_rejects_invalid_standalone_month_name_dates() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for input in [
        "Nov 0 1996",
        "31 November 1996",
        "Feb 29 1900",
        "29 February 1999",
        "Unknown 10 1996",
        "10 Novem 1996",
        "November 10 1996junk",
        "Nov 10 999999999999999999999",
        "Nov 10 1996 extra",
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -d '{input}' '+%F %T %z'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "", "{input}");
        assert_eq!(
            result.stderr,
            format!("date: unsupported or invalid date: {input}\n")
        );
        assert!(!result.used_typescript_bridge, "{input}");
    }
}
