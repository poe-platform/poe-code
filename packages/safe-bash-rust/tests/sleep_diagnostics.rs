use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn sleep_option_refusals_match_recorded_c_locale_diagnostics() {
    // GNU coreutils 9.7-3 C-locale records; no live native command in CI.
    for (argument, diagnostic) in [
        ("--wat", "unrecognized option '--wat'"),
        ("-abc", "invalid option -- 'a'"),
        ("--he=x", "option '--help' doesn't allow an argument"),
        ("--v=x", "option '--version' doesn't allow an argument"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: BTreeMap::from([("LC_ALL".into(), "C".into())]),
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("sleep '{argument}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{argument}");
        assert_eq!(result.stdout, "", "{argument}");
        assert_eq!(
            result.stderr,
            format!("sleep: {diagnostic}\nTry 'sleep --help' for more information.\n"),
            "{argument}"
        );
        assert_eq!(safe_bash_rust::commands::virtual_clock_elapsed_ms(), 0.0);
        assert!(!result.used_typescript_bridge, "{argument}");
    }
}

#[test]
fn all_invalid_sleep_operands_match_recorded_c_locale_diagnostics() {
    // GNU coreutils 9.7-3 C-locale records; no live native command in CI.
    for (command, diagnostics) in [
        (
            "sleep bad 0 worse",
            "sleep: invalid time interval 'bad'\nsleep: invalid time interval 'worse'\n",
        ),
        (
            "sleep nan -",
            "sleep: invalid time interval 'nan'\nsleep: invalid time interval '-'\n",
        ),
        (
            "sleep -- -0.001 -0x1p-20",
            "sleep: invalid time interval '-0.001'\nsleep: invalid time interval '-0x1p-20'\n",
        ),
        (
            "sleep '0 ' 0junk",
            "sleep: invalid time interval '0 '\nsleep: invalid time interval '0junk'\n",
        ),
        (
            "sleep \"a'b\" 'a\nb' 'é' 'a\\b'",
            "sleep: invalid time interval 'a\\'b'\nsleep: invalid time interval 'a\\nb'\nsleep: invalid time interval '\\303\\251'\nsleep: invalid time interval 'a\\\\b'\n",
        ),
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
            format!("{diagnostics}Try 'sleep --help' for more information.\n"),
            "{command:?}"
        );
        assert_eq!(
            safe_bash_rust::commands::virtual_clock_elapsed_ms(),
            0.0,
            "{command:?}"
        );
        assert!(!result.used_typescript_bridge, "{command:?}");
    }
}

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
