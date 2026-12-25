use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_unterminated_string_reports_a_diagnostic_without_a_number() {
    // Recorded GNU bc 1.07.1 output; no reference executable is needed.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell.exec("bc <<'INPUT'\n1\n\"abc\nINPUT").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "1\n");
    assert_eq!(result.stderr, "(standard_in) 2: illegal character: \"\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn bc_closed_strings_and_quotes_in_comments_remain_valid() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell
        .exec("bc <<'INPUT'\n/* \" */\n# \"\n\"a\nb\"\nprint \"c\\n\"\n2\nINPUT")
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "a\nbc\n2\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
