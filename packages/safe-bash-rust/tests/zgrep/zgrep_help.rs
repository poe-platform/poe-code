use safe_bash_rust::Shell;

#[test]
fn zgrep_help_describes_compressed_input_and_supported_options() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("zgrep --help").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert!(result.stdout.starts_with("Usage: zgrep "));
    assert!(result.stdout.contains("gzip"));
    assert!(result.stdout.contains("plain"));
    for option in [
        "--recursive",
        "--dereference-recursive",
        "--directories",
        "--devices",
    ] {
        assert!(!result.stdout.contains(option), "{option}");
    }
    assert!(!result.used_typescript_bridge);
}
