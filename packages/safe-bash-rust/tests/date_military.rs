use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_military_timezones() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU date output; B/L/N/T/X/Z are coreutils 9.7 date/mtz1..mtz6.
    for (suffix, expected) in [
        ("A", "08:00:00"),
        ("B", "07:00:00"),
        ("I", "00:00:00"),
        ("K", "23:00:00"),
        ("L", "22:00:00"),
        ("M", "21:00:00"),
        ("N", "10:00:00"),
        ("T", "16:00:00"),
        ("X", "20:00:00"),
        ("Y", "21:00:00"),
        ("Z", "09:00:00"),
        ("b", "07:00:00"),
        ("B DST", "06:00:00"),
        ("Z DST", "08:00:00"),
    ] {
        for prefix in ["", "2024-01-05 "] {
            let command = format!("LC_ALL=C TZ=UTC0 date -u -d '{prefix}09:00{suffix}' +%T");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, format!("{expected}\n"), "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
    for suffix in ["J", "j"] {
        let result = shell
            .exec(&format!("TZ=America/New_York date -d '2024-01-05 09:00{suffix}' +%s"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "1704463200\n");
        assert!(!result.used_typescript_bridge);
    }
    for suffix in ["JJ", "BB", "J DST", "B DST DST", "B extra"] {
        let result = shell
            .exec(&format!("TZ=UTC0 date -u -d '09:00{suffix}' +%T"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}
