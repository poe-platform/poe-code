use safe_bash_rust::Shell;

#[test]
fn htmlq_prefers_detected_base_and_falls_back_to_explicit_base() {
    // htmlq 0.5.0, upstream bfcb1d1d11a80fdd92c0dace1e7e559fbdb225cb:
    // detect_base(document).or(explicit), including recorded case Q15-base-precedence.
    for (input, options, expected) in [
        (
            r#"<base href="https://d.test/x/"><a href="?q">X</a>"#,
            "-B -b https://e.test/",
            "https://d.test/x/?q\n",
        ),
        (
            r#"<base href="https://d.test/x/"><a href="?q">X</a>"#,
            "-b https://e.test/ -B",
            "https://d.test/x/?q\n",
        ),
        (
            r#"<base href="https://d.test/x/"><a href="?q">X</a>"#,
            "-b https://e.test/",
            "https://e.test/?q\n",
        ),
        (
            r#"<a href="?q">X</a>"#,
            "-B -b https://e.test/",
            "https://e.test/?q\n",
        ),
        (
            r#"<base href="https://d.test/x/"><a href="?q">X</a>"#,
            "-B",
            "https://d.test/x/?q\n",
        ),
        (r#"<a href="?q">X</a>"#, "-B", "?q\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf %s '{input}' | htmlq a -a href {options}"))
            .unwrap();
        assert_eq!(
            result.exit_code, 0,
            "{input} ({options}): {}",
            result.stderr
        );
        assert_eq!(result.stderr, "", "{input} ({options})");
        assert_eq!(result.stdout, expected, "{input} ({options})");
    }
}
