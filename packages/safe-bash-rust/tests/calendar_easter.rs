use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ncal_computes_western_easter_without_the_typescript_bridge() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded BSD ncal civil dates in the C locale.
    for (script, expected) in [
        ("ncal -e 2026", "04/05/26"),
        ("ncal -he 2024", "03/31/24"),
        ("ncal -e 1818", "03/22/18"),
        ("ncal -e 1943", "04/25/43"),
        ("ncal -e 1954", "04/18/54"),
        ("ncal -e 2000", "04/23/00"),
        ("ncal -e 1582", "04/25/82"),
        ("ncal -Je 1582", "04/15/82"),
        ("ncal -eJ 2026", "04/05/26"),
        ("ncal -be 2026", "04/05/26"),
        ("cal -Ne 2026", "04/05/26"),
        ("cal -N -e 2026", "04/05/26"),
        ("SOURCE_DATE_EPOCH=1767225600 ncal -e", "04/05/26"),
    ] {
        let result = shell.exec(&format!("LC_ALL=C {script}")).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.stdout.trim(), expected, "{script}");
        assert!(result.stdout.ends_with('\n'));
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn easter_requires_a_valid_year_and_ncal_mode() {
    let (mut shell, _) = Shell::with_memory_fs();
    for script in [
        "ncal -e 0",
        "ncal -e 10000",
        "ncal -e April",
        "ncal -e ''",
        "ncal -e 4 2026",
        "ncal -e 5 4 2026",
        "cal -e 2026",
        "ncal -Ce 2026",
        "ncal -C -e 2026",
    ] {
        let result = shell.exec(&format!("LC_ALL=C {script}")).unwrap();
        assert_eq!(result.exit_code, 1, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        assert!(!result.stderr.is_empty(), "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
