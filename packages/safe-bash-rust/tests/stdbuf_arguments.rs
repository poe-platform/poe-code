use safe_bash_rust::Shell;

#[test]
fn stdbuf_missing_mode_distinguishes_short_and_long_options() {
    // GNU coreutils 9.7 diagnostics, with argv[0] normalized to stdbuf.
    for (option, diagnostic) in [
        ("-o", "option requires an argument -- 'o'"),
        ("-i", "option requires an argument -- 'i'"),
        ("-e", "option requires an argument -- 'e'"),
        ("--output", "option '--output' requires an argument"),
        ("--input", "option '--input' requires an argument"),
        ("--error", "option '--error' requires an argument"),
        ("--out", "option '--out' requires an argument"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_stream(
                &format!("stdbuf {option}"),
                std::iter::from_fn(|| panic!("missing mode must not read stdin")),
            )
            .unwrap();
        assert_eq!(result.exit_code, 125, "{option}: {result:?}");
        assert_eq!(result.stdout, "", "{option}");
        assert_eq!(
            result.stderr,
            format!("stdbuf: {diagnostic}\nTry 'stdbuf --help' for more information.\n"),
            "{option}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stdbuf_attached_modes_keep_leading_ascii_whitespace_support() {
    for option in ["-o", "-e", "--output=", "--error="] {
        for whitespace in ["", " ", "\t", "\n", "\r", "\u{b}", "\u{c}"] {
            for mode in ["L", "0", "4KiB"] {
                let (mut shell, _) = Shell::with_memory_fs();
                let script = format!("stdbuf '{option}{whitespace}{mode}' printf child");
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, 0, "{script:?}: {result:?}");
                assert_eq!(result.stdout, "child", "{script:?}");
                assert_eq!(result.stderr, "", "{script:?}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
