use safe_bash_rust::Shell;

#[test]
fn bc_undefined_function_recovers_at_the_next_input_line() {
    // Recorded GNU bc 1.07.1 output for the missing();99 / 4 regression.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("printf 'missing();99\\n4\\n' | bc").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "4\n");
    assert_eq!(
        result.stderr,
        "Runtime error (func=(main), adr=2): Function missing not defined.\n"
    );
}

#[test]
fn bc_undefined_function_unwinds_without_losing_prior_state() {
    for (program, expected) in [
        ("7;missing();99\n4\n", "7\n4\n"),
        ("missing();\n4\n", "4\n"),
        ("{missing();\n99}\n4\n", "4\n"),
        ("a=7\na=missing();99\na\n", "7\n"),
        (
            "define f(){auto a;a=2;return(missing());}\na=7\nf();99\na\n",
            "7\n",
        ),
        ("define f(x){88;return(x);}\nf(missing());99\n4\n", "4\n"),
        (
            "missing();99\ndefine missing(){return(5);}\nmissing()\n",
            "5\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf %s '{program}' | bc")).unwrap();
        assert!(!result.used_typescript_bridge, "{program}");
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr.lines().count(), 1, "{program}");
        assert!(
            result.stderr.contains("Function missing not defined."),
            "{program}: {}",
            result.stderr
        );
    }
}
