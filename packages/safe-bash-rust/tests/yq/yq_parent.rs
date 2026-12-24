use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn parent_matches_recorded_native_traversal() {
    // Recorded Mike Farah yq 4.53.3 output; reference tools never run in tests.
    for (expression, input, expected) in [
        (".a.b | parent", "a: {b: 1}\n", "{b: 1}\n"),
        (".a.b[1] | parent", "a: {b: [x, y]}\n", "[x, y]\n"),
        (".a.b[1] | parent(2)", "a: {b: [x, y]}\n", "{b: [x, y]}\n"),
        (".a.b | parent(0)", "a: {b: 1}\n", "1\n"),
        (".a.b | parent(2)", "a: {b: 1}\n", "a: {b: 1}\n"),
        (".a.b | parent(3)", "a: {b: 1}\n", ""),
        (".a.b | parent(9223372036854775807)", "a: {b: 1}\n", ""),
        ("parent", "a: 1\n", ""),
        (".a.b | parent | parent", "a: {b: 1}\n", "a: {b: 1}\n"),
        (".a.b | parent | path", "a: {b: 1}\n", "- a\n"),
        (".a.b | parent | key", "a: {b: 1}\n", "a\n"),
        (".a.b | parent(-1)", "a: {b: 1}\n", "a: {b: 1}\n"),
        (".a.b | parent(-2)", "a: {b: 1}\n", "{b: 1}\n"),
        (".a.b | parent(-3)", "a: {b: 1}\n", "1\n"),
        (".a.b | parent(-9223372036854775808)", "a: {b: 1}\n", "1\n"),
        (".a.b | parent()", "a: {b: 1}\n", "{b: 1}\n"),
        (".a.b | parent(+1)", "a: {b: 1}\n", "{b: 1}\n"),
        (".a.b | parent(01)", "a: {b: 1}\n", "{b: 1}\n"),
        (
            ".items[] | select(.n == 2) | .n | parent",
            "items: [{n: 1}, {n: 2}]\n",
            "{n: 2}\n",
        ),
        (".a.b | parent | .b = 3", "a: {b: 1}\n", "{b: 3}\n"),
        (".a.b | parent | . = {\"z\": 2}", "a: {b: 1}\n", "{z: 2}\n"),
        (
            ".a.b = 3 | .a.b | parent",
            "a: {b: 1, c: 2}\n",
            "{b: 3, c: 2}\n",
        ),
        (
            ".a[] | parent",
            "a: {b: 1, c: 2}\n",
            "{b: 1, c: 2}\n{b: 1, c: 2}\n",
        ),
        (
            ".a.b | parent",
            "a:\n  b: 1 # kept\n  c: two\n",
            "b: 1 # kept\nc: two\n",
        ),
        (
            ".a.b | parent",
            "a: {b: 1}\n---\na: {b: 2}\n",
            "{b: 1}\n---\n{b: 2}\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge, "{expression}");
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
    }
}

#[test]
fn parent_rejects_nonliteral_levels_and_overflow() {
    for (argument, error) in [
        ("1.5", "bad expression, please check expression syntax"),
        ("\"2\"", "bad expression, please check expression syntax"),
        (".", "bad expression, please check expression syntax"),
        ("1, 2", "bad expression, please check expression syntax"),
        (" 2 ", "bad expression, please check expression syntax"),
        (
            "9999999999999999999999999",
            "strconv.ParseInt: parsing \"9999999999999999999999999\": value out of range",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '.a.b | parent({argument})'"),
                ExecOptions {
                    stdin: Some("a: {b: 1}\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", format!("Error: {error}\n").as_str()),
            "{argument}"
        );
    }
}

#[test]
fn parent_walk_charges_the_step_budget() {
    for level in [0, -1] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_loop_iterations: 14,
            ..Default::default()
        });
        let result = shell
            .exec_with_options(
                &format!("yq '.a.b.c | parent({level})'"),
                ExecOptions {
                    stdin: Some("a: {b: {c: 1}}\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        if level == 0 {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "1\n");
        } else {
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains("maxSteps"), "{result:?}");
        }
    }
}
