use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn invalid_sleep_intervals_match_recorded_c_locale_diagnostics() {
    // GNU coreutils 9.7-3 C-locale records; no live native command in CI.
    for (command, diagnostic) in [
        ("sleep -- '-1e-9999'", "'-1e-9999'"),
        ("sleep -- '-0x1p-9999'", "'-0x1p-9999'"),
        ("sleep '\u{a0}0'", "'\\302\\2400'"),
        ("sleep -- '--help'", "'--help'"),
        ("sleep ''", "''"),
        ("sleep \"a'b\"", "'a\\'b'"),
        ("sleep 'a\nb'", "'a\\nb'"),
        ("sleep 'é'", "'\\303\\251'"),
        ("sleep 'a\\b'", "'a\\\\b'"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: BTreeMap::from([("LC_ALL".into(), "C".into())]),
                ..Default::default()
            },
        );
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command:?}");
        assert_eq!(result.stdout, "", "{command:?}");
        assert_eq!(
            result.stderr,
            format!(
                "sleep: invalid time interval {diagnostic}\nTry 'sleep --help' for more information.\n"
            ),
            "{command:?}"
        );
        assert!(!result.used_typescript_bridge, "{command:?}");
    }
}
