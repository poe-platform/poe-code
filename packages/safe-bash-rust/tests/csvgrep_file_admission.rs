use safe_bash_rust::{
    BackendMode, ExecOptions, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::structured::try_run_structured_command,
};
use std::sync::Arc;

#[test]
fn csvgrep_rejects_every_missing_match_file_before_processing_input() {
    // The first three cases record csvkit 2.2.0 / agate 1.14.2 on CPython 3.12.3.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf 'b\\n' > last").unwrap().exit_code, 0);
    for options in [
        "-c 1 -f missing -f last",
        "-c 1 -r '^a$' -f missing",
        "-n -f missing",
        "-c 1 -f last --file missing",
        "-n --add-bom --file missing",
        "-c 1 -r '[' -f missing",
        "-c 1 -f missing absent.csv",
    ] {
        for input in ["x,y\na,a\na,b\nb,a\nb,b\n", ""] {
            let result = shell
                .exec_with_options(
                    &format!("csvgrep {options}"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 2, "{options}: {result:?}");
            assert_eq!(result.stdout, "", "{options}");
            assert!(
                result
                    .stderr
                    .contains("argument -f/--file: can't open 'missing'"),
                "{options}: {result:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    assert_eq!(shell.exec("cat last").unwrap().stdout, "b\n");
}

#[test]
fn csvgrep_uses_only_the_final_valid_match_file() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'a\\n' > first; printf 'b\\n' > last; touch empty")
            .unwrap()
            .exit_code,
        0
    );
    for (options, expected) in [
        ("-c 1 -f first -f last", "x,y\nb,a\nb,b\n"),
        ("-c 1 --file last --file first", "x,y\na,a\na,b\n"),
        ("-c 1 -f first -f empty", "x,y\n"),
        ("-n -f first -f last", "  1: x\n  2: y\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("csvgrep {options}"),
                ExecOptions {
                    stdin: Some("x,y\na,a\na,b\nb,a\nb,b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {result:?}");
        assert_eq!(result.stdout, expected, "{options}");
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("cat first last empty").unwrap().stdout, "a\nb\n");
}

#[test]
fn csvgrep_match_file_admission_preserves_limits_and_releases_memory() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'a\\nb\\nc\\n' > values")
            .unwrap()
            .exit_code,
        0
    );
    for failure in [
        "memory",
        "cancelled",
        "maxInputBytes",
        "maxOutputBytes",
        "maxLoopIterations",
    ] {
        let mut limits = ShellLimits::default();
        match failure {
            "memory" => limits.max_memory_bytes = 1,
            "maxInputBytes" => limits.max_input_bytes = 4,
            "maxOutputBytes" => limits.max_output_bytes = 1,
            "maxLoopIterations" => limits.max_loop_iterations = 0,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancelled" {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "csvgrep",
            &[
                "-c".into(),
                "1".into(),
                "-f".into(),
                "values".into(),
                "-f".into(),
                if failure == "maxOutputBytes" {
                    "values"
                } else {
                    "missing"
                }
                .into(),
            ],
            "x\na\n",
            "/",
            &Default::default(),
            fs.as_ref(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{failure}: {result:?}");
        assert!(
            result
                .stderr
                .to_lowercase()
                .contains(&failure.to_lowercase()),
            "{failure}: {result:?}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{failure}");
    }
}
