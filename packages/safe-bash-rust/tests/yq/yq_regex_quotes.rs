use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_quoted_literals_match_native() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/regex-quote-cases.json"),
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
        let stderr = string(item.get("stderr").unwrap());
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!("{}: {result:?}, expected {expected:?}", command));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_quoted_literals_retain_work_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_loop_iterations: 10,
        ..Default::default()
    });
    let result = shell
        .exec_with_options(
            r#"yq 'match("\\Qabcdefghijklmnopqrstuvwxyz\\E")'"#,
            ExecOptions {
                stdin: Some("abcdefghijklmnopqrstuvwxyz".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.contains("maxSteps"), "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
}
