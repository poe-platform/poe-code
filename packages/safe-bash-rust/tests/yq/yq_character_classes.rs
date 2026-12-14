use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_character_classes_match_native() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/character-class-cases.json"),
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
        if result.exit_code != code
            || (if code == 0 || item.get("stderr").is_some() {
                result.stderr != stderr
            } else {
                !result.stderr.starts_with("Error: ")
            })
            || result.stdout != expected
        {
            failures.push(format!("{}: {result:?}, expected {expected:?}", command));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_character_classes_bound_search_and_output() {
    for (input, expression, steps, memory, message) in [
        (
            "a".repeat(100),
            "match(\"(?P<x>\\\\p{L})\"; \"g\")",
            100,
            100_000,
            "maxSteps",
        ),
        (
            "a".repeat(20),
            "[match(\"(?P<x>\\\\p{L})\"; \"g\")]",
            100_000,
            4096,
            "maxMemoryBytes",
        ),
        (
            "a".repeat(20),
            "match(\"(?P<x>\\\\p{L}+)+b\")",
            10_000,
            100_000,
            "maxSteps",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_loop_iterations: steps,
            max_memory_bytes: memory,
            ..Default::default()
        });
        let result = shell
            .exec_with_options(
                &format!("yq '{}'", expression),
                ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(message), "{result:?}");
        assert!(result.stdout.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
