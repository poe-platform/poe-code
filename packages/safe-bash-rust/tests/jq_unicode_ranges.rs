use safe_bash_rust::Shell;

#[test]
fn jq_character_ranges_follow_unicode_scalar_order() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Recorded jq 1.7.1 results, including reversed supplementary/BMP ranges.
    for (input, pattern, expected) in [
        ("🦊", "[a-\u{ffff}]", "false\n"),
        ("\u{e000}", "[a-🦊]", "true\n"),
        (
            "\u{e000}",
            "[🦊-\u{ffff}]",
            "\"Regex failure: empty range in char class\"\n",
        ),
        ("🦊", "[\u{e000}-🦊]", "true\n"),
        (
            "x",
            "[^🦊-\u{ffff}]",
            "\"Regex failure: empty range in char class\"\n",
        ),
        ("m", "[a-z]", "true\n"),
    ] {
        let result = shell
            .exec(&format!(
                "printf '%s\\n' '\"{input}\"' | jq -c 'try test(\"{pattern}\") catch .'"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{input}: {pattern}"
        );
    }
}
