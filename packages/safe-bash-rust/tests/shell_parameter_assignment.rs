use safe_bash_rust::Shell;

#[test]
fn parameter_assignment_returns_the_converted_value() {
    for operator in [":=", "="] {
        for (declaration, parameter, operand, expected) in [
            ("declare -i v", "v", "2+3", "5|5"),
            ("declare -u v", "v", "abc", "ABC|ABC"),
            ("declare -l v", "v", "ABC", "abc|abc"),
            ("declare -ai v", "v", "2+3", "5|5"),
            ("declare -Ai v", "v", "2+3", "5|5"),
            ("declare -au v", "v[0]", "abc", "ABC|ABC"),
            ("declare -i v; declare -n ref=v", "ref", "2+3", "5|5"),
            ("declare -ai v; declare -n ref='v[0]'", "ref", "2+3", "5|5"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let source = format!("{declaration}; printf '%s|%s' \"${{{parameter}{operator}{operand}}}\" \"$v\"");
            let result = shell.exec(&source).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn parameter_assignment_converts_once_and_only_when_missing() {
    for (source, expected) in [
        ("declare -i v; n=2; printf '%s|%s|%s' \"${v:=n++}\" \"$v\" \"$n\"", "2|2|3"),
        ("declare -i v; n=2; printf '%s|%s|%s' \"${v=n++}\" \"$v\" \"$n\"", "2|2|3"),
        ("declare -i v w; n=2; printf '%s|%s|%s|%s' \"${v:=${w:=n++}}\" \"$v\" \"$w\" \"$n\"", "2|2|2|3"),
        ("declare -i v w; n=2; printf '%s|%s|%s|%s' \"${v=${w=n++}}\" \"$v\" \"$w\" \"$n\"", "2|2|2|3"),
        ("declare -u v=''; printf '%s|%s' \"${v=abc}\" \"$v\"", "|"),
        ("declare -u v=''; printf '%s|%s' \"${v:=abc}\" \"$v\"", "ABC|ABC"),
        ("declare -i v=7; n=2; printf '%s|%s|%s' \"${v:=n++}\" \"$v\" \"$n\"", "7|7|2"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str(), result.stdout.as_str()), (0, "", expected), "{source}");
    }
}
