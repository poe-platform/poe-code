use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_illegal_tokens_report_syntax_errors_and_recover() {
    // GNU bc 1.07.1 recording for 1 / @ / 2: stdout "1\n2\n",
    // exit 0, stderr "(standard_in) 2: illegal character: @\n".
    // Native bc uses its existing syntax diagnostic for invalid expressions.
    for (input, expected) in [
        ("1\n@\n2\n", "1\n2\n"),
        ("1\n$\n2\n", "1\n2\n"),
        ("1\n1.2.3\n2\n", "1\n2\n"),
        ("7\n@\nlast\n", "7\n7\n"),
        ("a=7\na=@\na\n", "7\n"),
        ("1\n2+@\n3\n", "1\n3\n"),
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
        assert_eq!(result.stderr, "bc: syntax error\n", "{input:?}");
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}

#[test]
fn bc_uninitialized_variables_still_evaluate_to_zero() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("printf 'a;value_1;value_1+2\\n' | bc").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "0\n0\n2\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
