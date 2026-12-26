use safe_bash_rust::{
    BackendMode, ExecOptions, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn csvcut_headerless_names_follow_agate_repeated_letters() {
    // csvkit 2.2.0 / agate 1.14.2, recorded on Linux CPython 3.12.3.
    // The 29-field case is the recorded reference; later boundaries exercise
    // the same naming policy without invoking a reference subprocess.
    for (width, columns, expected) in [
        (29, "26-29", "z,aa,bb,cc\n26,27,28,29\n"),
        (29, "z,aa,bb,cc", "z,aa,bb,cc\n26,27,28,29\n"),
        (54, "51-54", "yy,zz,aaa,bbb\n51,52,53,54\n"),
        (3, "1-3", "a,b,c\n1,2,3\n"),
    ] {
        let input = (1..=width)
            .map(|number| number.to_string())
            .collect::<Vec<_>>()
            .join(",")
            + "\n";
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvcut -H -c {columns}"),
                ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{columns}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{columns}");
        assert_eq!(result.stdout, expected, "{columns}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvcut_headerless_names_obey_memory_work_and_cancellation_limits() {
    use safe_bash_rust::commands::structured::try_run_structured_command;

    for failure in ["memory", "maxLoopIterations", "cancelled"] {
        let mut limits = ShellLimits::default();
        match failure {
            "memory" => limits.max_memory_bytes = 128,
            "maxLoopIterations" => limits.max_loop_iterations = 2,
            _ => {}
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancelled" {
            budget.cancel_token.cancel();
        }
        let result = try_run_structured_command(
            "csvcut",
            &["-H".into(), "-c".into(), "26-29".into()],
            "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29\n",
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
fn csvcut_headerless_names_preserve_virtual_input_and_byte_limits() {
    let input = "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29\n";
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
            .exec(&format!("printf '%s' '{input}' > data.csv"))
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec("csvcut -H -c 26-29 data.csv").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "z,aa,bb,cc\n26,27,28,29\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat data.csv").unwrap().stdout, input);

    for failure in ["maxInputBytes", "maxOutputBytes"] {
        let mut limits = ShellLimits::default();
        if failure == "maxInputBytes" {
            limits.max_input_bytes = 8;
        } else {
            limits.max_output_bytes = 8;
        }
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            "csvcut -H -c 26-29",
            ExecOptions {
                stdin: Some(input.into()),
                ..Default::default()
            },
        );
        match result {
            Err(error) => assert!(error.contains(failure), "{failure}: {error}"),
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{failure}: {result:?}");
                assert!(result.stderr.contains(failure), "{failure}: {result:?}");
            }
        }
    }
}
