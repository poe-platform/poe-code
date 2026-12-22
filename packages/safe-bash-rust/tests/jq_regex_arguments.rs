use safe_bash_rust::Shell;

#[test]
fn regex_argument_generators_follow_jq_evaluation_order() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Recorded jq 1.7.1 results; scan evaluates patterns first, the others flags first.
    for (filter, expected) in [
        (
            r#"[match(("a","b");("","i"))|.string]"#,
            "[\"a\",\"b\",\"a\",\"b\"]\n",
        ),
        (
            r#"[capture(("(?<x>a)","(?<y>b)");("","i"))]"#,
            "[{\"x\":\"a\"},{\"y\":\"b\"},{\"x\":\"a\"},{\"y\":\"b\"}]\n",
        ),
        (r#"[test(("a","c");("","i"))]"#, "[true,false,true,false]\n"),
        (
            r#"[scan(("a","b");("","i"))]"#,
            "[\"a\",\"a\",\"b\",\"b\"]\n",
        ),
        (
            r#"first(match(("a",error("pattern"));("",error("flags"))))|.string"#,
            "\"a\"\n",
        ),
        (
            r#"try match(error("pattern");error("flags")) catch ."#,
            "\"flags\"\n",
        ),
        (
            r#"try capture(empty;error("flags")) catch ."#,
            "\"flags\"\n",
        ),
        (r#"try test(empty;error("flags")) catch ."#, "\"flags\"\n"),
        (r#"scan(empty;error("flags"))"#, ""),
        (
            r#"try scan("a";3) catch ."#,
            "\"string (\\\"g\\\") and number (3) cannot be added\"\n",
        ),
    ] {
        let result = shell
            .exec(&format!("printf '%s\\n' '\"ab\"' | jq -c '{filter}'"))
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
