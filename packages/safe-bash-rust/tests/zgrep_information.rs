use safe_bash_rust::Shell;

#[test]
fn zgrep_information_options_respect_wrapper_order() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (args, expected) in [
        ("--unknown --help", "help"),
        ("--help --unknown", "help"),
        ("--help --version", "help"),
        ("--version --help", "version"),
        ("--help=yes --version", "version"),
        ("--version=yes --help", "help"),
        ("-iVQ", "version"),
        ("-Q --version", "version"),
        ("-m bad --help", "help"),
        ("--help -r", "help"),
        ("--he --version", "help"),
        ("--help -f /missing", "help"),
        ("-e --help --version", "version"),
        ("-D read --help", "help"),
        ("-r --help", "error"),
        ("--recursive --version", "error"),
        ("-d read --help", "error"),
        ("-z --help", "error"),
        ("-az hit", "error"),
        ("-zV", "error"),
        ("-Vz", "version"),
        ("--help -z", "help"),
        ("--null-data --help", "error"),
        ("--null --help", "error"),
        ("--nu --version", "error"),
        ("--null-data=yes --help", "error"),
        ("--include=*.gz --help", "error"),
        ("--exclude=*.gz --version", "error"),
        ("--inc --help", "error"),
        ("--exc --help", "error"),
        ("--help --include=*.gz", "help"),
        ("-e -z --help", "help"),
    ] {
        let result = shell.exec(&format!("zgrep {args}")).unwrap();
        assert_eq!(
            result.exit_code,
            if expected == "error" { 2 } else { 0 },
            "{args}: {result:?}"
        );
        if expected == "error" {
            assert!(result.stderr.contains("not supported"));
            assert_eq!(result.stdout, "");
        } else {
            assert_eq!(result.stderr, "");
            if expected == "help" {
                assert!(result.stdout.starts_with("Usage:"), "{args}: {result:?}");
            } else {
                assert_eq!(result.stdout, "zgrep (safe-bash)\n");
            }
        }
        assert!(!result.used_typescript_bridge);
    }
    for args in ["--version --unknown", "--unknown --help"] {
        assert_eq!(shell.exec(&format!("grep {args}")).unwrap().exit_code, 2);
    }
}
