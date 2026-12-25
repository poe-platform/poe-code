use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_auto_pager_preserves_captured_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell
        .exec("printf 'a old z\\n' > old; printf 'a new z\\n' > new; cp old ./-a; cp old ./--auto-pager; export PAGER='cat missing-pager-input'")
        .unwrap();
    // GNU wdiff 1.2.2 uses normal markers and status 1 for captured output.
    for command in [
        "wdiff -a old new",
        "wdiff --auto-pager old new",
        "wdiff old -a new",
        "wdiff old new --auto-pager",
        "wdiff -aa --auto-pager old new",
        "cat old | wdiff -a - new",
        "cat new | wdiff --auto-pager old -",
        "wdiff -a -- -a new",
        "wdiff -- --auto-pager new",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "a [-old-] {+new+} z\n", "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    for flag in ["-a", "--auto-pager"] {
        let command = format!("wdiff {flag} old old");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "a old z\n", "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    let result = shell.exec("wdiff -a1 old new").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "a {+new+} z\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    for command in [
        "wdiff --auto-pager=yes old new",
        "wdiff -ax old new",
        "wdiff -a old",
        "wdiff -a - -",
        "wdiff -a old missing",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(!result.stderr.is_empty(), "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}
