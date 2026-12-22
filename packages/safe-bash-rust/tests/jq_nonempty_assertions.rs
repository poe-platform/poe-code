use safe_bash_rust::Shell;

#[test]
fn nonempty_modifier_filters_whole_matches_not_assertion_bodies() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Recorded jq 1.7.1 results. Empty lookaround bodies may participate in
    // a consuming match; the n modifier only rejects empty whole matches.
    for (pattern, ordinary, nonempty) in [
        ("(?=())a", "[\"a\"]\n", "[\"a\"]\n"),
        ("(?<=())a", "[\"a\"]\n", "[\"a\"]\n"),
        ("(?!())a", "[]\n", "[]\n"),
        ("(?=())", "[\"\"]\n", "[]\n"),
        ("(?<empty>)a", "[\"a\"]\n", "[\"a\"]\n"),
    ] {
        for flags in ["", "n", "ln"] {
            let result = shell
                .exec(&format!(
                    "printf '%s\\n' '\"aa\"' | jq -c '[match(\"{pattern}\";\"{flags}\")|.string]'"
                ))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, if flags.is_empty() { ordinary } else { nonempty }, ""),
                "{pattern}; {flags}"
            );
        }
    }
}
