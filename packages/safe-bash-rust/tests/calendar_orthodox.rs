use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn orthodox_easter_uses_the_requested_date_calendar() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded BSD ncal 12.1.8 dates in LC_ALL=C.
    for (args, expected) in [
        ("-o 2026", "04/12/26"),
        ("-o -J 2026", "03/30/26"),
        ("-Jo 2026", "03/30/26"),
        ("-jo 2026", "04/12/26"),
        ("-bo 2026", "04/12/26"),
        ("-eo 2026", "04/12/26"),
        ("-oe 2026", "04/12/26"),
        ("-o 2024", "05/05/24"),
        ("-oJ 2024", "04/22/24"),
        ("-o 2100", "05/02/00"),
        ("-oJ 2100", "04/18/00"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C ncal {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn orthodox_easter_defaults_to_the_current_year() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("LC_ALL=C SOURCE_DATE_EPOCH=1767225600 ncal -o")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "04/12/26\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn orthodox_easter_rejects_invalid_years_and_cal_mode() {
    let (mut shell, _) = Shell::with_memory_fs();
    for script in [
        "ncal -o 0",
        "ncal -o 10000",
        "ncal -o April",
        "ncal -o ''",
        "ncal -o 4 2026",
        "cal -o 2026",
        "ncal -Co 2026",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 1, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        assert!(!result.stderr.is_empty(), "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
