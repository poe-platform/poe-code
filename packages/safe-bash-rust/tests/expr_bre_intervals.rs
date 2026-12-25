use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn expr_bre_intervals_match_recorded_gnu_results() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU coreutils results with LC_ALL=C; no reference process runs in CI.
    let mut failures = Vec::new();
    for (expression, exit_code, stdout, stderr) in [
        (r"a : 'a\{,2\}'", 0, "1\n", ""),
        (r"a : 'a\{,\}'", 0, "1\n", ""),
        (r"aaa : 'a\{,2\}'", 0, "2\n", ""),
        (r"aaa : 'a\{,\}'", 0, "3\n", ""),
        (r"b : 'a\{,2\}b'", 0, "1\n", ""),
        (r"b : 'a\{,\}b'", 0, "1\n", ""),
        (r"b : 'a\{,2\}'", 1, "0\n", ""),
        (r"a : 'a\{,0\}'", 1, "0\n", ""),
        (r"aaa : 'a\{2\}'", 0, "2\n", ""),
        (r"aaa : 'a\{2,\}'", 0, "3\n", ""),
        (r"a : 'a\{2,3\}'", 1, "0\n", ""),
        (r"aaab : 'a*b'", 0, "4\n", ""),
        (r"ac : 'a*b'", 1, "0\n", ""),
        (r"abab : '\(ab\)\1'", 0, "ab\n", ""),
        (r"ab : '\1'", 2, "", "expr: Invalid back reference\n"),
        (r"a : 'a\{\}'", 2, "", "expr: Invalid content of \\{\\}\n"),
        (
            r"a : 'a\{2,1\}'",
            2,
            "",
            "expr: Invalid content of \\{\\}\n",
        ),
        (
            r"a : 'a\{,32768\}'",
            2,
            "",
            "expr: Regular expression too big\n",
        ),
    ] {
        let result = shell.exec(&format!("LC_ALL=C expr {expression}")).unwrap();
        assert!(!result.used_typescript_bridge);
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (exit_code, stdout, stderr)
        {
            failures.push(format!(
                "{expression}: {result:?}; expected {:?}",
                (exit_code, stdout, stderr)
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
