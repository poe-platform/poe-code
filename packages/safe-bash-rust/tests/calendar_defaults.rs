use safe_bash_rust::Shell;

#[test]
fn ncal_defaults_to_sunday_and_honors_explicit_week_starts() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (flags, first, last) in [
        ("", "Su     4 11 18 25", "Sa  3 10 17 24 31"),
        ("-s", "Su     4 11 18 25", "Sa  3 10 17 24 31"),
        ("-M", "Mo     5 12 19 26", "Su  4 11 18 25"),
        ("-N", "Mo     5 12 19 26", "Su  4 11 18 25"),
    ] {
        let result = shell.exec(&format!("ncal {flags} 1 2032")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stderr, "");
        let lines: Vec<_> = result.stdout.lines().collect();
        assert_eq!(lines[1].trim_end(), first, "{flags}");
        assert_eq!(lines[7].trim_end(), last, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
}
