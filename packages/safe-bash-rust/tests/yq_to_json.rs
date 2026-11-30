use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_to_json_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/to-json-cases.json"),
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
fn yq_to_json_bounds_encoding_allocations() {
    for expression in ["to_json(1000000)", "to_json(1000)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_memory_bytes: 4096,
            ..Default::default()
        });
        let result = shell.exec_with_options(
            &format!("yq '{expression}'"),
            ExecOptions {
                stdin: Some("a: [1, 2, 3, 4]\n".into()),
                ..Default::default()
            },
        ).unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
