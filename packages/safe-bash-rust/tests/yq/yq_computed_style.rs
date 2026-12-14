use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_computed_style_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/computed-style-cases.json"),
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
    for item in cases {
        let Value::Array(args) = item.get("args").unwrap() else {
            panic!("args")
        };
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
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
        let stderr = item.get("stderr").map(string).unwrap_or_default();
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!(
                "{} on {:?}: {result:?}, expected {expected:?}",
                command,
                string(item.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn computed_styles_obey_candidate_memory_and_work_limits() {
    for (limits, expected) in [
        (
            safe_bash_rust::ShellLimits {
                max_memory_bytes: 8192,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_loop_iterations: 8,
                ..Default::default()
            },
            "maxSteps",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let result = shell
            .exec_with_options(
                "yq '(null + .[]) | style'",
                ExecOptions {
                    stdin: Some(format!("[{}]", vec!["\"same\""; 64].join(", "))),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_computed_values_keep_json_type_semantics() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -nr '(null + \"abc\") | type'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "string\n", "")
    );
}
