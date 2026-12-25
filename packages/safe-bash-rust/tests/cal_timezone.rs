use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn cal_selects_the_reproducible_month_in_the_shell_timezone() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Local dates at these UTC instants, including both sides of a year boundary
    // and summer midnight (07:00 UTC) in Los Angeles.
    for (epoch, zone, month, year) in [
        (1767225600, "America/Los_Angeles", 12, 2025),
        (1767225600, "PST8PDT", 12, 2025),
        (1767225600, "UTC", 1, 2026),
        (1767225600, "Asia/Tokyo", 1, 2026),
        (1767196800, "Asia/Tokyo", 1, 2026),
        (1780297199, "America/Los_Angeles", 5, 2026),
        (1780297200, "America/Los_Angeles", 6, 2026),
        (1780297200, "PST8PDT,M3.2.0,M11.1.0", 6, 2026),
        (0, "UTC+1", 12, 1969),
        (1767225600, "", 1, 2026),
        (1767225600, "Unknown/Timezone", 1, 2026),
    ] {
        let command = format!("LC_ALL=C SOURCE_DATE_EPOCH={epoch} TZ='{zone}' cal");
        let result = shell.exec(&command).unwrap();
        let expected = shell.exec(&format!("cal {month} {year}")).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(result.stdout, expected.stdout, "{command}");
    }
}

#[test]
fn calendar_defaults_and_explicit_dates_keep_their_layouts() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (args, explicit) in [("cal", "cal 1 2026"), ("ncal", "ncal 1 2026")] {
        let result = shell
            .exec(&format!("SOURCE_DATE_EPOCH=1767225600 {args}"))
            .unwrap();
        let expected = shell.exec(explicit).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected.stdout);
    }
    for (args, explicit) in [
        ("ncal", "ncal 12 2025"),
        ("cal -3", "cal -3 12 2025"),
        ("cal -y", "cal 2025"),
        ("cal --month 2", "cal 2 2025"),
        ("cal 1 2026", "cal 1 2026"),
        ("ncal -d 2026-01", "ncal 1 2026"),
    ] {
        let result = shell
            .exec(&format!(
                "SOURCE_DATE_EPOCH=1767225600 TZ=America/Los_Angeles {args}"
            ))
            .unwrap();
        let expected = shell.exec(explicit).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        assert_eq!(result.stdout, expected.stdout, "{args}");
    }
}
