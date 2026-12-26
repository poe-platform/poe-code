use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvgrep_matches_python_named_backreferences() {
    // Recorded csvkit 2.2.0 expectation; no reference subprocess is needed.
    for (options, input, expected) in [
        (
            "-c 1 -r '(?P<x>a)(?P=x)'",
            "x\naa\nab\nbaa\n",
            "x\naa\nbaa\n",
        ),
        ("-c 1 -r '(?P<x>a)(?P=x)' -i", "x\naa\nab\nbaa\n", "x\nab\n"),
        (
            "-c 1 -r '^(z)(?P<x>a|b)(?P=x)$'",
            "x\nzaa\nzbb\nzab\n",
            "x\nzaa\nzbb\n",
        ),
        (
            "-c 1 -r '^(?P<x>é+)(?P=x)$'",
            "x\néé\né\néééé\n",
            "x\néé\néééé\n",
        ),
        (
            "-c 1 -r '(?i)^(?P<x>a)(?P=x)$'",
            "x\naA\nAa\nab\n",
            "x\naA\nAa\n",
        ),
        (
            "-c 1 -r '^(?P<x>a)?b(?P=x)$'",
            "x\nb\naba\nab\n",
            "x\naba\n",
        ),
        (
            "-c 1 -r '^(?P<outer>(?P<inner>a)b)(?P=inner)(?P=outer)$'",
            "x\nabaab\nabbab\n",
            "x\nabaab\n",
        ),
        (
            "-c 1 -r '()()()()()()()()()(?P<x>a)(?P=x)'",
            "x\naa\nab\n",
            "x\naa\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvgrep {options}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvgrep_named_backreferences_read_only_the_selected_virtual_file() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'x\\naa\\nab\\nbaa\\n' > input.csv")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell
        .exec("csvgrep -c 1 -r '(?P<x>a)(?P=x)' input.csv")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "x\naa\nbaa\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        shell.exec("cat input.csv").unwrap().stdout,
        "x\naa\nab\nbaa\n"
    );
}

#[test]
fn csvgrep_rejects_invalid_named_backreferences() {
    for pattern in [
        "(?P=missing)",
        "(?P<x>a)(?P=x",
        "(?P<x>a)(?P<x>b)",
        "(?P<1>a)(?P=1)",
        "(?P<x>a(?P=x))",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvgrep -c 1 -r '{pattern}'"),
                ExecOptions {
                    stdin: Some("x\naa\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "", "{pattern}");
        assert!(result.stderr.starts_with("csvgrep:"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvgrep_named_backreferences_preserve_budgets() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::structured::try_run_structured_command,
    };

    for (failure, limits) in [
        ("cancelled", ShellLimits::default()),
        (
            "maxLoopIterations",
            ShellLimits {
                max_loop_iterations: 50,
                ..Default::default()
            },
        ),
        (
            "memory",
            ShellLimits {
                max_memory_bytes: 128,
                ..Default::default()
            },
        ),
        (
            "maxInputBytes",
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
        ),
        (
            "maxOutputBytes",
            ShellLimits {
                max_output_bytes: 2,
                ..Default::default()
            },
        ),
    ] {
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancelled" {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "csvgrep",
            &[
                "-c".into(),
                "1".into(),
                "-r".into(),
                "(?P<x>a+)(?P=x)$".into(),
            ],
            &format!("x\naa\n{}b\n", "a".repeat(128)),
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1, "{failure}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result
                .stderr
                .to_lowercase()
                .contains(&failure.to_lowercase()),
            "{failure}: {result:?}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
