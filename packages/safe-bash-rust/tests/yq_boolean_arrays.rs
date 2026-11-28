use safe_bash_rust::Shell;

#[test]
fn yq_boolean_array_operations_match_typescript() {
    for (input, expression, expected) in [
        ("[true, false]", "any, all", "true\nfalse\n"),
        ("[1, 5]", "any_c(. > 3), all_c(. > 3)", "true\nfalse\n"),
        (
            "[]",
            "any, all, any_c(. > 3), all_c(. > 3)",
            "false\ntrue\nfalse\ntrue\n",
        ),
        (
            "[1, 2]",
            "any_c(select(false)), all_c(select(false))",
            "false\ntrue\n",
        ),
        (
            "[1, 2]",
            "any_c((false, true)), all_c((false, true))",
            "false\nfalse\n",
        ),
        (
            "[1, 2]",
            "any_c((true, false)), all_c((true, false))",
            "true\ntrue\n",
        ),
        ("[{\"ok\": true}, 1]", "any_c(.ok)", "true\n"),
        ("[{\"ok\": false}, 1]", "all_c(.ok)", "false\n"),
        ("[0, \"\", [], {}]", "any, all", "true\ntrue\n"),
        (
            "{\"threshold\": 3, \"values\": [4, 5]}",
            ".threshold as $n | .values | all_c(. > $n)",
            "true\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '%s' '{input}' | yq -N '{expression}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn yq_boolean_array_errors_match_typescript() {
    for expression in ["any", "all", "any_c(.)", "all_c(.)"] {
        for (input, tag) in [
            ("{}", "!!map"),
            ("null", "!!null"),
            ("true", "!!bool"),
            ("text", "!!str"),
            ("3", "!!int"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec(&format!("printf '%s' '{input}' | yq -N '{expression}'"))
                .unwrap();
            let name = if expression.starts_with("any") {
                "any"
            } else {
                "all"
            };
            assert_eq!(result.exit_code, 1, "{expression}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!("Error: {name} only supports arrays, was {tag}\n")
            );
        }
    }
    for expression in ["any_c", "all_c", "any_c()", "all_c()"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '[]' | yq -N '{expression}'"))
            .unwrap();
        let name = expression.trim_end_matches("()");
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("Error: '{name}' expects 1 arg but received none\n")
        );
    }
}

#[test]
fn yq_boolean_extensions_do_not_change_jq() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf '[1,2]' | jq 'any(. > 1), all(. > 1)'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "true\nfalse\n");
    let result = shell.exec("printf '[1,2]' | jq 'any_c(. > 1)'").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.starts_with("jq:"));
}

#[test]
fn yq_boolean_predicates_evaluate_all_results_before_using_the_first() {
    for expression in [
        "any_c((true, error(\"unused\")))",
        "all_c((false, error(\"unused\")))",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf '[1,2]' | yq -N '{expression}'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "Error: unused\n");
    }
}
