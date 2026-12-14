use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_contains_matches_native() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/contains-cases.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!("cases")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for item in cases {
        let command = format!(
            "yq '{}'",
            string(item.get("expression").unwrap()).replace('\'', "'\\''")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string(item.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(item.get("stdout").unwrap());
        let code = if let Some(Value::Number(code)) = item.get("exitCode") {
            code.to_string().parse::<i32>().unwrap()
        } else {
            0
        };
        let stderr = string(item.get("stderr").unwrap());
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!("{}: {result:?}, expected {expected:?}", command));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_contains_bounds_comparison_work() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_loop_iterations: 2000,
        ..Default::default()
    });
    let input = format!(
        "[{}]",
        vec![format!("\"{}\"", "x".repeat(100)); 40].join(",")
    );
    let result = shell
        .exec_with_options(
            "yq 'contains([\"missing\"])'",
            ExecOptions {
                stdin: Some(input),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("maxSteps"), "{result:?}");
}
