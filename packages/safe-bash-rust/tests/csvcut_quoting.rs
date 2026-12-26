use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvcut_filters_numeric_zero_but_preserves_quoted_zero() {
    // Recorded csvkit 2.2.0 / agate 1.14.2 on Linux CPython 3.12.3.
    let input = "\"x\",\"y\"\n0,\"keep\"\n\"0\",\"keep\"\n-0,\"keep\"\n1,\"\"\n";
    for quoting in ["-u 2", "--quoting 2", "-u2", "--quoting=2"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvcut {quoting} -c 1 -x"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{quoting}: {result:?}");
        assert_eq!(result.stderr, "", "{quoting}");
        assert_eq!(result.stdout, "x\n0\n1.0\n", "{quoting}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvcut_quoting_preserves_projection_dialects_and_partial_output() {
    for (options, input, stdout, stderr) in [
        (
            "-u 2 -c 1",
            "\"x\",\"y\"\n0,\"a\"\n-0,\"b\"\n\"01\",2\n",
            "x\n0.0\n-0.0\n01\n",
            "",
        ),
        (
            "-u 2 -c 1 -x",
            "\"x\"\n0.0\n-0.0\n0e3\n\"0.0\"\n1.25\n1e16\n1e-5\nnan\ninf\n-inf\n",
            "x\n0.0\n1.25\n1e+16\n1e-05\nnan\ninf\n-inf\n",
            "",
        ),
        (
            "-u 2 -x -c 1,2 -l",
            "\"x\",\"y\"\n0,\"\"\n0,\"keep\"\n\"0\",0\n",
            "line_number,x,y\n1,0.0,keep\n2,0,0.0\n",
            "",
        ),
        (
            "-u 2 -H -x -c 1",
            "0,\"a\"\n\"0\",\"b\"\n1,\"c\"\n",
            "a\n0\n1.0\n",
            "",
        ),
        (
            "-u 2 -S -q @ -d ';' -K 1 -x -c 1",
            "skip\n@x@;@y@\n 0;@a@\n @0@;@b@\n 1;@c@\n",
            "x\n0\n1.0\n",
            "",
        ),
        (
            "-u 0 -x -c 1",
            "x\n0\n\"0\"\n-0\n1\n",
            "x\n0\n0\n-0\n1\n",
            "",
        ),
        (
            "-u 1 -x -c 1",
            "\"x\"\n0\n\"0\"\n-0\n1\n",
            "x\n0\n0\n-0\n1\n",
            "",
        ),
        ("-u 3 -x -c 1", "x\n\"0\"\n", "x\n\"\"\"0\"\"\"\n", ""),
        (
            "-u 2 -c 1",
            "\"x\",\"y\"\n1,\"ok\"\n2,bad\n",
            "x\n1.0\n",
            "ValueError: could not convert string to float: 'bad'\n",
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
                &format!("csvcut {options}"),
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
fn csvcut_numeric_quoting_preserves_resource_limits() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::structured::try_run_structured_command,
    };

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
            "maxOutputBytes" => limits.max_output_bytes = 7,
            "maxLoopIterations" => limits.max_loop_iterations = 2,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancelled" {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "csvcut",
            &[
                "-u".into(),
                "2".into(),
                "-c".into(),
                "1".into(),
                "-x".into(),
            ],
            "\"x\",\"y\"\n0,\"keep\"\n\"0\",\"keep\"\n-0,\"keep\"\n1,\"\"\n",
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

#[test]
fn csvcut_numeric_quoting_reads_without_mutating_the_virtual_file() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let input = "\"x\",\"y\"\n0,\"keep\"\n\"0\",\"keep\"\n-0,\"keep\"\n1,\"\"\n";
    assert_eq!(
        shell
            .exec(&format!("cat > values.csv <<'CSV'\n{input}CSV\n"))
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec("csvcut -u 2 -c 1 -x values.csv").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "x\n0\n1.0\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat values.csv").unwrap().stdout, input);
}
