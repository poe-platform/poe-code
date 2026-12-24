use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

// Frozen Mike Farah yq 4.53.3 and 4.54.3 results; reference tools never run in CI.
#[test]
fn yq_format_datetime_matches_native() {
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/yq-format-datetime.json")).unwrap();
    let mut failures = Vec::new();
    for case in cases.as_array().unwrap() {
        let expression = case["expression"].as_str().unwrap();
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{}'", expression.replace('\'', "'\\''")),
                ExecOptions {
                    stdin: Some(case["input"].as_str().unwrap().to_owned()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        if result.exit_code != case["exitCode"].as_i64().unwrap() as i32
            || result.stdout != case["stdout"].as_str().unwrap()
            || result.stderr != case["stderr"].as_str().unwrap()
        {
            failures.push(format!("{case}: {result:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_format_datetime_bounds_work_and_output() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_loop_iterations: 100,
                ..Default::default()
            },
            "maxSteps",
        ),
        (
            ShellLimits {
                max_memory_bytes: 2048,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let result = shell
            .exec_with_options(
                &format!("yq 'format_datetime(\"{}\")'", "January".repeat(200)),
                ExecOptions {
                    stdin: Some("2024-02-29T12:00:00Z\n".to_owned()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty(), "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
    }
}
