use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn jq_labels_scope_generators_and_input_errors() {
    for (filter, input, expected) in [
        ("label $x | [(1,break $x)],2", "null", ""),
        (
            "label $outer | (label $out | 1,break $outer),2",
            "null",
            "1\n",
        ),
        ("[label $x | (label $x | 1,break $x),2]", "null", "[1,2]\n"),
        ("label $x | try break $x catch .__jq", "1 2 3", "0\n1\n2\n"),
        ("label $x | try break $x catch error(.)", "null", ""),
        ("label $x | 1,error({__jq:0}),2", "null", "1\n"),
        (
            "try (label $l | input) catch .",
            "null [",
            "\"Unfinished JSON term at EOF at line 1, column 6\"\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("jq -c '{filter}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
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
        assert!(!result.used_typescript_bridge);
    }
}
