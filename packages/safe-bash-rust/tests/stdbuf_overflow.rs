use safe_bash_rust::Shell;

#[test]
fn stdbuf_preserves_size_overflow_reasons_without_running_child() {
    // Recorded GNU coreutils 9.7 diagnostics in LC_ALL=C.
    for (mode, reason) in [
        (
            "18446744073709551616",
            "Value too large for defined data type",
        ),
        ("16E", "Value too large for defined data type"),
        ("18446744073709551616x", "Numerical result out of range"),
    ] {
        for option in ["--input", "--output", "--error"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec(&format!(
                    "LC_ALL=C stdbuf {option}={mode} sh -c 'touch /child-ran; printf child'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 125, "{option}={mode}: {result:?}");
            assert_eq!(result.stdout, "", "{option}={mode}");
            assert_eq!(
                result.stderr,
                format!("stdbuf: invalid mode '{mode}': {reason}\n"),
                "{option}={mode}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("test -e /child-ran").unwrap().exit_code, 1);
        }
    }
}
