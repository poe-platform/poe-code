use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn yq_sort_keys_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/sort-keys-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let command = args
            .iter()
            .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        let Value::Array(expected) = case.get("expected").unwrap() else {
            panic!("expected")
        };
        let (mut shell, _) = Shell::with_memory_fs();
        if let Some(env) = case.get("env").and_then(|env| env.get("YQ_PARITY_VALUE")) {
            shell
                .exec(&format!(
                    "export YQ_PARITY_VALUE='{}'",
                    string(env).replace('\'', "'\\''")
                ))
                .unwrap();
        }
        let result = shell
            .exec(&format!(
                "yq {command} <<'YAML'\n{}YAML",
                string(case.get("input").unwrap())
            ))
            .unwrap();
        if Value::Number(f64::from(result.exit_code)) != expected[0]
            || result.stdout != string(&expected[1])
            || result.stderr != string(&expected[2])
        {
            failures.push(format!(
                "{command} on {}: {result:?}; expected {expected:?}",
                string(case.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn sort_keys_obeys_work_and_memory_limits() {
    for (limits, expected) in [
        (
            safe_bash_rust::ShellLimits {
                max_loop_iterations: 100,
                ..Default::default()
            },
            "maxSteps",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let input = (0..64)
            .map(|i| format!("key{}: {{z: 2, a: 1}}\n", 64 - i))
            .collect::<String>();
        let result = shell
            .exec_with_options(
                "yq 'sort_keys(..)'",
                safe_bash_rust::ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
