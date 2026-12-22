use safe_bash_rust::Shell;

#[test]
fn longest_modifier_searches_remaining_text_by_utf8_byte_length() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (input, filter, expected) in [
        (
            "ab",
            r#"[match("a|ab";"l")|[.offset,.string]]"#,
            "[[0,\"ab\"]]\n",
        ),
        (
            "zaaa",
            r#"[match("z|a+";"l")|[.offset,.string]]"#,
            "[[1,\"aaa\"]]\n",
        ),
        (
            "ab abb a",
            r#"[match("ab|abb|a";"gl")|[.offset,.string]]"#,
            "[[3,\"abb\"],[7,\"a\"]]\n",
        ),
        (
            "a 🦊",
            r#"[match("a|🦊";"l")|[.offset,.string]]"#,
            "[[2,\"🦊\"]]\n",
        ),
        (
            "aaaa aa",
            r#"[match("a+?";"l")|[.offset,.string]]"#,
            "[[0,\"aaaa\"]]\n",
        ),
        (
            "aba",
            r#"[match("a|ab";"gl")|[.offset,.string]]"#,
            "[[0,\"ab\"],[2,\"a\"]]\n",
        ),
        ("ab", r#"capture("(?<x>a|ab)";"l")"#, "{\"x\":\"ab\"}\n"),
        ("ab", r#"[match("x*";"ln")]"#, "[]\n"),
        ("zaaa", r#"sub("z|a+";"X";"l")"#, "\"zX\"\n"),
        ("zaaa", r#"gsub("z|a+";"X";"l")"#, "\"zX\"\n"),
        ("ab abb", r#"[scan("ab|abb";"l")]"#, "[\"abb\"]\n"),
        ("ab abb", r#"[splits("ab|abb";"l")]"#, "[\"ab \",\"\"]\n"),
    ] {
        let result = shell
            .exec(&format!("printf '%s\\n' '\"{input}\"' | jq -c '{filter}'"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{filter}"
        );
    }
}
