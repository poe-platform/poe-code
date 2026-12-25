use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Recorded GNU expr 9.4 expectations; the two reported pairs also match GNU 9.7.
// No reference process is run by these tests.
#[test]
fn leading_brace_text_in_capture_is_literal() {
    let result = shell()
        .exec(r"LC_ALL=C expr '{1}a' : '\(\{1\}a\)'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "{1}a\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn brace_text_after_begin_anchor_is_literal() {
    let result = shell().exec(r"LC_ALL=C expr '{1}' : '^\{1\}'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "3\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn bre_literals_repetition_and_backreference_controls() {
    let mut shell = shell();
    for (expression, code, stdout, stderr) in [
        (r"'{1}' : '\{1\}'", 0, "3\n", ""),
        (r"'{1}' : 'x\|\{1\}'", 0, "3\n", ""),
        (r"'{1}a' : '\(^\{1\}a\)'", 0, "{1}a\n", ""),
        (r"'{2}a' : '\(\{1\}a\)'", 1, "\n", ""),
        (r"'x{1}' : '^\{1\}'", 1, "0\n", ""),
        (r"'aaa' : 'a\{2\}'", 0, "2\n", ""),
        (r"'a' : 'a\{2\}'", 1, "0\n", ""),
        (r"'abc' : '\(ab\).*'", 0, "ab\n", ""),
        (r"'abab' : '\(ab\)\1'", 0, "ab\n", ""),
        (r"'a' : '\1'", 2, "", "expr: Invalid back reference\n"),
        (
            r"'a' : 'a\{2,1\}'",
            2,
            "",
            "expr: Invalid content of \\{\\}\n",
        ),
    ] {
        let source = format!("LC_ALL=C expr {expression}");
        let result = shell.exec(&source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{source}"
        );
        assert!(!result.used_typescript_bridge, "{source}");
    }
}
