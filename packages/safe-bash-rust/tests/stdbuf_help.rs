use safe_bash_rust::Shell;

#[test]
fn stdbuf_information_rejects_attached_arguments_without_running_child_or_reading_input() {
    // GNU coreutils 9.7, LC_ALL=C, with argv[0] normalized to stdbuf.
    let (mut shell, _) = Shell::with_memory_fs();
    for (option, name) in [
        ("--he=yes", "--help"),
        ("--help=yes", "--help"),
        ("--h=", "--help"),
        ("--ver=yes", "--version"),
        ("--version=yes", "--version"),
        ("--v=", "--version"),
    ] {
        let result = shell
            .exec_with_stream(
                &format!("stdbuf -oL {option} sh -c 'touch /child-ran; cat; exit 7'"),
                std::iter::from_fn(|| panic!("invalid options must not read stdin")),
            )
            .unwrap();
        assert_eq!(result.exit_code, 125, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert_eq!(
            result.stderr,
            format!(
                "stdbuf: option '{name}' doesn't allow an argument\nTry 'stdbuf --help' for more information.\n"
            ),
            "{option}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("test ! -e /child-ran").unwrap().exit_code, 0);
    }
}

#[test]
fn stdbuf_help_explains_modes_suffixes_and_exit_statuses() {
    let (mut shell, _) = Shell::with_memory_fs();
    for option in ["--h", "--he", "--hel", "--help"] {
        let result = shell.exec(&format!("stdbuf {option}")).unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!(result.stderr, "");
        // Semantic guidance recorded from GNU coreutils 9.7 help, with requests
        // described honestly for Safe Bash's unchanged virtual streams.
        for guidance in [
            "'L' the corresponding stream is requested to be line buffered",
            "invalid with standard input",
            "'0' the corresponding stream is requested to be unbuffered",
            "fully buffered stream with a size of MODE bytes",
            "MODE is a number",
            "KB 1000, K 1024, MB 1000*1000, M 1024*1024",
            "G,T,P,E,Z,Y,R,Q",
            "KiB=K, MiB=M",
            "125  if stdbuf itself fails",
            "126  if COMMAND is found but cannot be invoked",
            "127  if COMMAND cannot be found",
            "otherwise the exit status of COMMAND",
            "virtual streams are unchanged",
        ] {
            assert!(
                result.stdout.contains(guidance),
                "{option}: missing {guidance:?}"
            );
        }
        assert!(!result.stdout.contains("GNU"));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stdbuf_information_does_not_run_child_or_read_input() {
    let (mut shell, _) = Shell::with_memory_fs();
    for option in [
        "--h",
        "--he",
        "--hel",
        "--help",
        "--v",
        "--ve",
        "--ver",
        "--version",
    ] {
        let result = shell
            .exec_with_stream(
                &format!("stdbuf -oL {option} sh -c 'touch /child-ran; cat; exit 7'"),
                std::iter::from_fn(|| panic!("stdbuf information must not read stdin")),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        if "--version".starts_with(option) {
            assert_eq!(
                result.stdout,
                format!("stdbuf (safe-bash) {}\n", env!("CARGO_PKG_VERSION")),
                "{option}"
            );
        } else {
            assert!(result.stdout.starts_with("Usage: stdbuf "));
        }
        assert_eq!(shell.exec("test ! -e /child-ran").unwrap().exit_code, 0);
    }
}
