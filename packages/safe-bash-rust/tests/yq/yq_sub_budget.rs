use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

fn limited(expression: &str, input: &str, steps: usize, memory: usize, diagnostic: &str) {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_loop_iterations: steps,
        max_memory_bytes: memory,
        ..Default::default()
    });
    let result = shell
        .exec_with_options(
            &format!("yq '{expression}'"),
            ExecOptions {
                stdin: Some(input.into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{expression}: {result:?}");
    assert!(result.stdout.is_empty(), "{result:?}");
    assert!(result.stderr.contains(diagnostic), "{result:?}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_sub_charges_regex_compilation() {
    limited(
        &format!("sub(\"{}\"; \"x\")", "b".repeat(200)),
        "a",
        100,
        100_000,
        "maxSteps",
    );
}

#[test]
fn yq_sub_charges_capture_scanning() {
    limited(
        r#"sub("(?P<x>a)"; "$x")"#,
        "aaaaaaaaaaaa",
        100,
        100_000,
        "maxSteps",
    );
}

#[test]
fn yq_sub_charges_unsuccessful_search() {
    limited(
        r#"sub("(?P<x>a+)+b"; "x")"#,
        "aaaaaaaaaaaa",
        1000,
        100_000,
        "maxSteps",
    );
}

#[test]
fn yq_sub_charges_replacement_expansion() {
    limited(
        &format!("sub(\"a\"; \"{}\")", "x".repeat(256)),
        "aaaaaaaaaaaa",
        2000,
        100_000,
        "maxSteps",
    );
}

#[test]
fn yq_sub_bounds_output_growth() {
    limited(
        &format!("sub(\"a\"; \"{}\")", "é".repeat(64)),
        &"a".repeat(64),
        100_000,
        4096,
        "maxMemoryBytes",
    );
}

#[test]
fn yq_sub_bounds_regex_storage() {
    limited(
        &format!("sub(\"{}\"; \"x\")", "b".repeat(200)),
        "a",
        100_000,
        4096,
        "maxMemoryBytes",
    );
}
