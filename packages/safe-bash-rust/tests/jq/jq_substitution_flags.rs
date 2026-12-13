use safe_bash_rust::Shell;

#[test]
fn jq_substitution_accepts_native_extended_and_multiline_flags() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (filter, expected) in [
        (r#""ab ab" | sub("a b";"joined";"x")"#, "\"joined ab\"\n"),
        (
            r#""ab ab" | gsub("a b";"joined";"x")"#,
            "\"joined joined\"\n",
        ),
        (
            r#""ab ab" | sub("(?<first>a) # comment\n b";.first;"xg")"#,
            "\"a a\"\n",
        ),
        (r#""a\nb" | gsub("a.b";"joined";"p")"#, "\"joined\"\n"),
        (r#""a\nb" | sub("a.b";"joined";"m")"#, "\"joined\"\n"),
        (r#""a\nb" | sub("a.b";"joined";"s")"#, "\"a\\nb\"\n"),
    ] {
        let result = shell.exec(&format!("jq -nc '{filter}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{filter}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec(r#"jq -nc '"ab" | gsub("ab";"x";"z")'"#).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            5,
            "",
            "jq: error (at <unknown>): zg is not a valid modifier string\n"
        )
    );
}
