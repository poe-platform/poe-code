use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_array_addition_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/array-addition-cases.json"),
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
fn jq_array_addition_still_rejects_non_array_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    for rhs in ["true", "3", "1.5", "\"x\"", "{\"a\":2}"] {
        let result = shell.exec(&format!("jq -n '[1,2] + {rhs}'")).unwrap();
        assert_eq!(result.exit_code, 5, "{result:?}");
        assert!(result.stderr.contains("cannot be added"), "{result:?}");
    }
}

#[test]
fn yq_array_append_obeys_memory_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 16384,
        ..Default::default()
    });
    let result = shell.exec("yq -n '[\"x\" * 8000] + (\"x\" * 8000)'").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
}
