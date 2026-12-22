use safe_bash_rust::Shell;

#[test]
fn extended_regex_mode_obeys_inline_scope_and_preserves_literal_whitespace() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Recorded jq 1.7.1 results, also checked against the published JS runtime.
    for (input, filter, expected) in [
        (r#""ab""#, r#"match("(?x:a b)")|.string"#, "\"ab\"\n"),
        (r#""abc d""#, r#"match("(?x:a b)c d")|.string"#, "\"abc d\"\n"),
        (r#""ab""#, r#"match("(?x)a # comment\n b")|.string"#, "\"ab\"\n"),
        (r#""a bc""#, r#"match("(?x:a(?-x: b)c)")|.string"#, "\"a bc\"\n"),
        (r#""a b""#, r#"match("(?-x:a b)";"x")|.string"#, "\"a b\"\n"),
        (r#""a#b""#, r#"match("(?x:a[ #]b)")|.string"#, "\"a#b\"\n"),
        (r#""a b""#, r#"match("(?x:a\\ b)")|.string"#, "\"a b\"\n"),
        (r#""aaa""#, r#"match("(?x:a #comment\n +)")|.string"#, "\"aaa\"\n"),
        (r#""X""#, r#"match("(?ix:x)")|.string"#, "\"X\"\n"),
        (r#""(+?|{})""#, r#"match("\\(\\+\\?\\|\\{\\}\\)")|.string"#, "\"(+?|{})\"\n"),
        (r#""x""#, r#"test("(?-:x)")"#, "true\n"),
        (r#""x""#, r#"try test("(?i") catch ."#, "\"Regex failure: end pattern in group\"\n"),
        (r#""x""#, r#"try test("(?P<x>x)") catch ."#, "\"Regex failure: undefined group option\"\n"),
    ] {
        let result = shell.exec(&format!("printf '%s\\n' '{input}' | jq -c '{filter}'")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()),
            (0, expected, ""), "{filter}");
    }
}
