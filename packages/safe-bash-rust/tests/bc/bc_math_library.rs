use safe_bash_rust::Shell;

#[test]
fn bc_math_library_functions_require_the_library_option() {
    // Recorded GNU bc 1.07.1 regression: abort this line, then resume at 4.
    for (call, name) in [
        ("s(1)", "s"),
        ("c(1)", "c"),
        ("a(1)", "a"),
        ("l(1)", "l"),
        ("e(1)", "e"),
        ("j(1,1)", "j"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("bc <<'INPUT'\n{call};9\n4\nINPUT"))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{call}");
        assert_eq!(result.stdout, "4\n", "{call}");
        // The native evaluator does not track GNU VM instruction addresses.
        assert_eq!(result.stderr.lines().count(), 1, "{call}");
        assert!(
            result
                .stderr
                .ends_with(&format!("Function {name} not defined.\n")),
            "{call}"
        );
    }
}

#[test]
fn bc_math_library_admission_is_independent_of_scale() {
    for option in ["-l", "--mathlib", "-ql"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "bc {option} <<'INPUT'\nscale=0;s(0);c(0);a(0);l(1);e(0);j(0,0)\nINPUT"
            ))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{option}");
        assert_eq!(result.stdout, "0\n1\n0\n0\n1\n1\n", "{option}");
        assert_eq!(result.stderr, "", "{option}");
    }

    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("bc <<'INPUT'\nscale=20\ns(1);9\n4\nINPUT")
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "4\n");
    assert!(result.stderr.contains("Function s not defined."));
}

#[test]
fn bc_user_math_definitions_work_with_or_without_the_library() {
    for option in ["", "-l"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "bc {option} <<'INPUT'\ndefine s(x) {{return(x+1);}}\ns(1);sqrt(4);length(123);scale(1.23)\nINPUT"
            ))
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{option}");
        let expected = if option.is_empty() {
            "2\n2\n3\n2\n"
        } else {
            "2\n2.00000000000000000000\n3\n2\n"
        };
        assert_eq!(result.stdout, expected, "{option}");
        assert_eq!(result.stderr, "", "{option}");
    }
}
