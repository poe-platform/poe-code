use safe_bash_rust::Shell;

#[test]
fn numbering_styles_match_recorded_gnu_results() {
    // The stdin cases agree with GNU coreutils 9.7 and 9.10; the remaining
    // controls were recorded with GNU coreutils 9.4, LC_ALL=C, TZ=UTC0.
    // Reference executables are not needed at test time.
    for (args, input, expected) in [
        ("-b all", "stdin\\n", "     1\tstdin\n"),
        ("-b tjunk", "stdin\\n", "     1\tstdin\n"),
        ("-b a", "A\\n\\nB\\n", "     1\tA\n     2\t\n     3\tB\n"),
        ("-b all", "A\\n\\nB\\n", "     1\tA\n     2\t\n     3\tB\n"),
        ("-b t", "A\\n\\nB\\n", "     1\tA\n       \n     2\tB\n"),
        ("-b tjunk", "A\\n\\nB\\n", "     1\tA\n       \n     2\tB\n"),
        ("-b n", "A\\n\\nB\\n", "       A\n       \n       B\n"),
        ("-b none", "A\\n\\nB\\n", "       A\n       \n       B\n"),
        ("-b 'p^A$'", "A\\n\\nB\\n", "     1\tA\n       \n       B\n"),
        (
            "-b 'p^A\\{2\\}$'",
            "A\\nAA\\nB\\n",
            "       A\n     1\tAA\n       B\n",
        ),
        ("-b p", "A\\n\\nB\\n", "     1\tA\n     2\t\n     3\tB\n"),
        ("-ball -l2", "\\n\\nA\\n", "       \n     1\t\n     2\tA\n"),
        (
            "-hall -btjunk -fnone",
            "\\134:\\134:\\134:\\nH\\n\\n\\134:\\134:\\nB\\n\\n\\134:\\nF\\n\\n",
            "\n     1\tH\n     2\t\n\n     1\tB\n       \n\n       F\n       \n",
        ),
        (
            "--header-numbering=none --body-numbering=all --footer-numbering=tjunk",
            "\\134:\\134:\\134:\\nH\\n\\n\\134:\\134:\\nB\\n\\n\\134:\\nF\\n\\n",
            "\n       H\n       \n\n     1\tB\n     2\t\n\n     1\tF\n       \n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '{input}' | LC_ALL=C TZ=UTC0 nl {args}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn invalid_first_characters_are_still_rejected() {
    for option in ["-b", "-h", "-f"] {
        for style in ["", "xall", "All", " t", "é"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec(&format!("printf 'stdin\\n' | nl {option} '{style}'"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{option} {style}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!("nl: invalid numbering style: '{style}'\n")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
