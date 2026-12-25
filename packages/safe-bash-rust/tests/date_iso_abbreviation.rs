use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_accepts_iso_abbreviation_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.4 outputs; no reference process is needed.
    for (option, expected) in [
        ("--iso", "1970-01-01\n"),
        ("--iso=sec", "1970-01-01T00:00:00+00:00\n"),
        ("--iso=ns", "1970-01-01T00:00:00,000000000+00:00\n"),
        ("--iso-8601=seconds", "1970-01-01T00:00:00+00:00\n"),
    ] {
        let command = format!("LC_ALL=C TZ=UTC0 date {option} -d @0");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
