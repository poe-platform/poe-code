use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_accepts_relative_second_abbreviations() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils date output; no reference process is run here.
    for unit in ["sec", "secs", "second", "seconds"] {
        let command =
            format!("LC_ALL=C TZ=UTC0 date -d '1970-01-01 00:00:00 UTC 1 {unit}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "1970-01-01 00:00:01 +0000\n", "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn date_accepts_relative_minute_abbreviations() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils date outputs, including signed and ago controls.
    for (relative, expected) in [
        ("1 minute", "1970-01-01 00:01:00 +0000\n"),
        ("1 minutes", "1970-01-01 00:01:00 +0000\n"),
        ("1 min", "1970-01-01 00:01:00 +0000\n"),
        ("2 mins", "1970-01-01 00:02:00 +0000\n"),
        ("1 MIN", "1970-01-01 00:01:00 +0000\n"),
        ("-1 min", "1969-12-31 23:59:00 +0000\n"),
        ("1 min ago", "1969-12-31 23:59:00 +0000\n"),
    ] {
        let command =
            format!("LC_ALL=C TZ=UTC0 date -d '1970-01-01 00:00:00 UTC {relative}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn date_rejects_unsupported_relative_abbreviations() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for relative in ["1 hr", "1 m", "1 minu", "1.5 min"] {
        let input = format!("1970-01-01 00:00:00 UTC {relative}");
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
