use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_accepts_separated_and_attached_relative_signs() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils 9.4 outputs; the explicit base avoids the host clock.
    for (relative, expected) in [
        ("- 1 year", "1969-12-31 23:59:59 +0000\n"),
        ("+ 1 year", "1971-12-31 23:59:59 +0000\n"),
        ("-1 year", "1969-12-31 23:59:59 +0000\n"),
        ("+1 year", "1971-12-31 23:59:59 +0000\n"),
    ] {
        let command =
            format!("LC_ALL=C TZ=UTC0 date -d '1970-12-31T23:59:59+00:00 {relative}' '+%F %T %z'");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
