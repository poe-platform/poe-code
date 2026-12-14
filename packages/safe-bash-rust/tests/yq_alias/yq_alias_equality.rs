use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn alias_equality_preserves_node_identity() {
    for (definition, scalar_equal) in [
        ("true", "true\n"),
        ("7", "true\n"),
        ("false", "true\n"),
        ("\"x\"", "true\n"),
        ("null", "true\n"),
        ("[1, 2]", "false\n"),
        ("{x: 1}", "false\n"),
    ] {
        let input = format!("a: &v {definition}\nb: *v\n");
        for (expression, expected) in [
            (".b == .b", "false\n"),
            (".b != .b", "true\n"),
            (".b == .a", "false\n"),
            (".a == .b", "false\n"),
            (".a == .a", scalar_equal),
            (". == .", "false\n"),
            ("[.b] == [.b]", "false\n"),
            ("[.b] != [.b]", "true\n"),
            ("[.a] == [.a]", "false\n"),
            (".b as $v | $v == $v", "false\n"),
            (".b == $missing", "false\n"),
            ("$missing == .b", "false\n"),
            (".b != $missing", "true\n"),
            ("select(.b) | .b", "*v\n"),
            ("select(.b == .b) | .b", ""),
            ("select(.b != .b) | .b", "*v\n"),
            ("explode(.) | .b == .b", scalar_equal),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq '{expression}'"),
                    ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "{definition}: {expression}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn alias_comparison_does_not_change_plain_values_or_jq() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (command, expected) in [
        ("yq '.a == .b'", "true\n"),
        ("yq '.a != .b'", "false\n"),
        ("yq 'select(.a == .b) | .a'", "7\n"),
        ("yq 'select(false) | .a'", ""),
        ("jq '.a == .b'", "true\n"),
        ("yq '[.a] == [.a]'", "false\n"),
        ("jq '[.a] == [.a]'", "true\n"),
    ] {
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("{\"a\":7,\"b\":7}".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{command}");
    }
}
