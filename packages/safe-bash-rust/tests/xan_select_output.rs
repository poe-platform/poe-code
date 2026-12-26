use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn literal_select_preserves_csv_output() {
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/xan-select-output.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("xan select {}", case["args"].as_str().unwrap()),
                ExecOptions {
                    stdin: Some(case["input"].as_str().unwrap().into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{case}: {result:?}");
        assert_eq!(result.stderr, "", "{case}");
        assert!(!result.used_typescript_bridge);
        let output = if let Some(file) = case["file"].as_str() {
            assert_eq!(result.stdout, "", "{case}");
            shell.exec(&format!("cat {file}")).unwrap().stdout
        } else {
            result.stdout
        };
        assert_eq!(output, case["output"].as_str().unwrap(), "{case}");
    }
}

#[test]
fn literal_select_checks_each_row_budget_before_publishing() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.exec("printf KEEP > selected.csv").unwrap();
    shell.set_limits(ShellLimits {
        max_loop_iterations: 3,
        ..Default::default()
    });
    let result = shell.exec_with_options(
        "xan select name -o selected.csv",
        ExecOptions {
            stdin: Some("name\na\nb\nc\nd\n".into()),
            ..Default::default()
        },
    );
    match result {
        Ok(result) => {
            assert_ne!(result.exit_code, 0);
            assert_eq!(result.stdout, "");
            assert!(result.stderr.contains("maxLoopIterations"), "{result:?}");
        }
        Err(error) => assert!(error.contains("maxLoopIterations"), "{error}"),
    }
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("cat selected.csv").unwrap().stdout, "KEEP");
}
