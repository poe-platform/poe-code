use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

// Recorded Mike Farah yq 4.53.3 and 4.54.3 results; no reference process is needed.
#[test]
fn yq_sort_by_preserves_flow_style() {
    check("sort_by(.x)", "[{x: 2}, {x: 1}]\n", "[{x: 1}, {x: 2}]\n");
}

#[test]
fn yq_group_by_preserves_child_flow_style() {
    check(
        "group_by(.x)",
        "[{x: a}, {x: b}, {x: a}]\n",
        "- - {x: a}\n  - {x: a}\n- - {x: b}\n",
    );
}

#[test]
fn yq_unique_by_preserves_flow_style() {
    check(
        "unique_by(.x)",
        "[{x: a, y: 1}, {x: a, y: 2}]\n",
        "[{x: a, y: 1}]\n",
    );
}

#[test]
fn yq_sequence_styles_follow_nodes_instead_of_equal_values_or_positions() {
    for (expression, input, expected) in [
        (
            "sort_by(.x)",
            "- {x: 2, label: \"same\"}\n- x: 1\n  label: 'same'\n",
            "- x: 1\n  label: 'same'\n- {x: 2, label: \"same\"}\n",
        ),
        ("sort_by(.x)", "- {x: a}\n- x: a\n", "- {x: a}\n- x: a\n"),
        (
            "group_by(.x)",
            "- {x: a}\n- x: a\n",
            "- - {x: a}\n  - x: a\n",
        ),
        (
            "unique_by(.x)",
            "- {x: a, label: \"first\"}\n- x: a\n  label: second\n",
            "- {x: a, label: \"first\"}\n",
        ),
        ("sort_by(.)", "['b', \"a\"]\n", "[\"a\", 'b']\n"),
        ("unique_by(.)", "[\"a\", 'a']\n", "[\"a\"]\n"),
        (
            ".items |= sort_by(.x)",
            "items: [{x: 2}, {x: 1}]\n",
            "items: [{x: 1}, {x: 2}]\n",
        ),
    ] {
        check(expression, input, expected);
    }
}

#[test]
fn yq_sequence_style_empty_collections() {
    for expression in ["sort_by(.x)", "group_by(.x)", "unique_by(.x)"] {
        check(expression, "[]\n", "[]\n");
    }
}

#[test]
fn yq_sequence_style_retention_obeys_memory_and_work_limits() {
    let input = format!(
        "[{}]\n",
        (0..16)
            .map(|index| format!("{{x: \"{index}\", y: 'b'}}"))
            .collect::<Vec<_>>()
            .join(", ")
    );
    for (limits, expected) in [
        (
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 4096,
                ..Default::default()
            },
            "maxSteps",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        for expression in [".", "sort_by(.x)", "group_by(.x)", "unique_by(.x)"] {
            let result = shell
                .exec_with_options(
                    &format!("yq '{expression}'"),
                    ExecOptions {
                        stdin: Some(input.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(!result.used_typescript_bridge);
            if expression == "." {
                assert_eq!(result.exit_code, 0, "{expected}: {result:?}");
            } else {
                assert_ne!(result.exit_code, 0, "{expression}: {result:?}");
                assert!(result.stderr.contains(expected), "{expression}: {result:?}");
                assert_eq!(result.stdout, "");
            }
        }
    }
}

fn check(expression: &str, input: &str, expected: &str) {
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
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, expected, ""),
        "{expression} on {input:?}"
    );
}
