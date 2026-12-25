use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn csvgrep_nonnumeric_quoting_preserves_numeric_and_string_cells() {
    // Recorded csvkit 2.2.0 / agate 1.14.2 on CPython 3.12.3.
    // Keep the reference results here; no native subprocess is needed.
    for quoting in ["-u 2", "--quoting 2", "-u2", "--quoting=2"] {
        for (filter, code, stdout, stderr) in [
            (
                "-m 0",
                1,
                "x,y\n",
                "TypeError: argument of type 'float' is not iterable\n",
            ),
            ("-f values", 0, "x,y\n0,b\n", ""),
        ] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            assert_eq!(shell.exec("printf '0\\n' > values").unwrap().exit_code, 0);
            let result = shell
                .exec_with_options(
                    &format!("csvgrep {quoting} -c 1 {filter}"),
                    ExecOptions {
                        stdin: Some("\"x\",\"y\"\n0,\"a\"\n\"0\",\"b\"\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.stdout, stdout, "{quoting} {filter}: {result:?}");
            assert_eq!(result.stderr, stderr, "{quoting} {filter}");
            assert_eq!(result.exit_code, code, "{quoting} {filter}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("cat values").unwrap().stdout, "0\n");
        }
    }
}

#[test]
fn csvgrep_quoting_keeps_dialect_selection_and_partial_output() {
    for (options, input, stdout, stderr) in [
        (
            "-u 0 -c 1 -m 0",
            "\"x\",\"y\"\n0,\"a\"\n\"0\",\"b\"\n",
            "x,y\n0,a\n0,b\n",
            "",
        ),
        (
            "-u 1 -c 1 -m 0",
            "\"x\",\"y\"\n0,\"a\"\n\"0\",\"b\"\n",
            "x,y\n0,a\n0,b\n",
            "",
        ),
        (
            "-u 2 -c 2 -m a",
            "\"x\",\"y\"\n0,\"a\"\n",
            "x,y\n0.0,a\n",
            "",
        ),
        (
            "-u 2 -c 1,2 -a -m 0",
            "\"x\",\"y\"\n\"0\",1\n",
            "x,y\n0,1.0\n",
            "",
        ),
        ("-u 2 -c 1,2 -m 0", "\"x\",\"y\"\n\"x\",1\n", "x,y\n", ""),
        ("-u 2 -H -c 1 -m 0", "\"0\",\"b\"\n", "a,b\n0,b\n", ""),
        (
            "-u 2 -S -q @ -d ';' -K 1 -c 1 -m 0",
            "skip\n@x@;@y@\n @0@;@b@\n",
            "x,y\n0,b\n",
            "",
        ),
        (
            "-u 2 -c 1 -m 0",
            "\"x\",\"y\"\n\"0\",\"b\"\n0,\"a\"\n",
            "x,y\n0,b\n",
            "TypeError: argument of type 'float' is not iterable\n",
        ),
        (
            "-u 2 -c 1 -m 0",
            "\"x\",\"y\"\nno,\"a\"\n",
            "x,y\n",
            "ValueError: could not convert string to float: 'no'\n",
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
        assert_eq!(result.stdout, stdout, "{options}: {result:?}");
        assert_eq!(result.stderr, stderr, "{options}");
        assert_eq!(result.exit_code, i32::from(!stderr.is_empty()), "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvgrep_quoting_preserves_resource_limits() {
    use safe_bash_rust::{ExecutionBudget, commands::structured::try_run_structured_command};

    for failure in [
        "memory",
        "cancelled",
        "maxInputBytes",
        "maxOutputBytes",
        "maxLoopIterations",
    ] {
        let mut limits = ShellLimits::default();
        match failure {
            "memory" => limits.max_memory_bytes = 128,
            "maxInputBytes" => limits.max_input_bytes = 8,
            "maxOutputBytes" => limits.max_output_bytes = 8,
            "maxLoopIterations" => limits.max_loop_iterations = 2,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancelled" {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "csvgrep",
            &[
                "-u".into(),
                "2".into(),
                "-c".into(),
                "1".into(),
                "-m".into(),
                "0".into(),
            ],
            "\"x\",\"y\"\n\"0\",\"a\"\n\"0\",\"b\"\n",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1, "{failure}: {result:?}");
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
