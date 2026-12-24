use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unknown_getconf_variable_matches_recorded_glibc_result() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded with LC_ALL=C and empty stdin; no external tool runs in this test.
    let result = shell.exec("getconf NOT_A_REAL_SETTING").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "getconf: Unrecognized variable `NOT_A_REAL_SETTING'\n"
    );
}

#[test]
fn getconf_preserves_known_values_and_pathname_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (command, status, stdout, stderr) in [
        // Recorded glibc success cases.
        ("getconf LONG_BIT", 0, "64\n", ""),
        ("getconf NAME_MAX /", 0, "255\n", ""),
        // The native virtual PATH and pathname diagnostics remain unchanged.
        ("getconf PATH", 0, "/usr/local/bin:/usr/bin:/bin\n", ""),
        (
            "getconf LINK_MAX",
            1,
            "",
            "getconf: LINK_MAX requires a pathname\n",
        ),
        (
            "getconf NAME_MAX /missing-getconf",
            1,
            "",
            "getconf: /missing-getconf: No such file or directory\n",
        ),
        (
            "getconf LONG_BIT /",
            1,
            "",
            "getconf: LONG_BIT does not accept a pathname\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(result.exit_code, status, "{command}: {result:?}");
        assert_eq!(result.stdout, stdout, "{command}");
        assert_eq!(result.stderr, stderr, "{command}");
    }
}
