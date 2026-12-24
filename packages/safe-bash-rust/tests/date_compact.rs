use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_compact_calendar_inputs() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // GNU coreutils 9.7 date/datevtime-1 and neighboring calendar controls.
    for (input, expected) in [
        ("000909", "2000-09-09 00:00:00"),
        ("680105", "2068-01-05 00:00:00"),
        ("690105", "1969-01-05 00:00:00"),
        ("990105", "1999-01-05 00:00:00"),
        ("000229", "2000-02-29 00:00:00"),
        ("00690105", "0069-01-05 00:00:00"),
        ("20240105", "2024-01-05 00:00:00"),
        ("240105 03:04:05 +0200", "2024-01-05 01:04:05"),
        ("240105 1 day", "2024-01-06 00:00:00"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -d '{input}' '+%Y-%m-%d %T'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
        assert_eq!(result.stderr, "", "{input}");
        assert!(!result.used_typescript_bridge);
    }
    for input in [
        "000000", "001301", "000900", "000931", "010229", "690229", "0009090",
        "000909junk", "000909 24:00",
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 date -d '{input}' '+%Y-%m-%d %T'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{input}: {result:?}");
        assert_eq!(result.stdout, "", "{input}");
        assert!(!result.stderr.is_empty(), "{input}");
        assert!(!result.used_typescript_bridge);
    }
}
