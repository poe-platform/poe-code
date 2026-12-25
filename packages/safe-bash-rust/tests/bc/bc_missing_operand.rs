use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_missing_operands_report_syntax_errors_and_recover() {
    // GNU bc 1.07.1 recordings: exit 0, the stdout below, and
    // `(standard_in) <next line>: syntax error\n` for the incomplete line.
    // Before this fix, native `1+` printed `1`, `1*` printed `0`, and
    // `1/` stopped with a divide-by-zero runtime error (exit 1).
    for (input, expected) in [
        ("1+\n", ""),
        ("1*\n", ""),
        ("1/\n", ""),
        ("1+\n2+2\n3+3\n", "4\n6\n"),
        ("1*\n2+2\n3+3\n", "4\n6\n"),
        ("1/\n2+2\n3+3\n", "4\n6\n"),
        ("7\n1+\nlast\n", "7\n7\n"),
        ("a=7\na=1+\na\n", "7\n"),
        (
            "1+ \n999999999999999999999999+1\n",
            "1000000000000000000000000\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("bc <<'INPUT'\n{input}INPUT")).unwrap();
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input:?}");
        assert_eq!(
            result.stderr.lines().count(),
            1,
            "{input:?}: {}",
            result.stderr
        );
        assert!(
            result.stderr.contains("syntax error"),
            "{input:?}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}

#[test]
fn bc_incomplete_parentheses_recover_at_the_next_line() {
    // Recorded GNU bc 1.07.1 bytes; no reference process is used by this test.
    for (input, stdout, stderr) in [
        ("1\n(2+3\n4\n", "1\n4\n", "(standard_in) 3: syntax error\n"),
        (
            "1\n((2+3)\n4\n",
            "1\n4\n",
            "(standard_in) 3: syntax error\n",
        ),
        ("a=7\na=(2+3\na\n", "7\n", "(standard_in) 3: syntax error\n"),
        (
            "1\n(2+3 # comment\n4\n",
            "1\n4\n",
            "(standard_in) 3: syntax error\n",
        ),
        (
            "1\n/* comment\n */(2+3\n4\n",
            "1\n4\n",
            "(standard_in) 4: syntax error\n",
        ),
        ("1\n(2+3\nquit\n", "1\n", "(standard_in) 3: syntax error\n"),
        ("1\n(2+3", "1\n", "(standard_in) 1: syntax error\n"),
        (
            "1\n(2+\\\n3\n4\n",
            "1\n4\n",
            "(standard_in) 4: syntax error\n",
        ),
        (
            "1\n(2+3\n(4+5\n6\n",
            "1\n6\n",
            "(standard_in) 3: syntax error\n(standard_in) 4: syntax error\n",
        ),
        ("1\nhalt\n(2+3\n4\n", "1\n", ""),
        ("(2+\\\n3)\n4\n", "5\n4\n", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("printf '%s' '{input}' | bc")).unwrap();
        assert_eq!(result.stdout, stdout, "{input:?}");
        assert_eq!(result.stderr, stderr, "{input:?}");
        assert_eq!(result.exit_code, 0, "{input:?}");
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}
