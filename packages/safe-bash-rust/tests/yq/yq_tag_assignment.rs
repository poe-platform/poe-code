use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_tag_assignments_match_native() {
    let Value::Array(mut cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/tag-assignment-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    // Additional native 4.54.3 cases cover incompatible tags and first-result
    // assignment semantics where the TypeScript implementation still differs.
    let Value::Array(native_cases) = json::parse(
        include_bytes!("../fixtures/yq-tag-assignment.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    cases.extend(native_cases);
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
                    env: [("DOC".into(), string(item.get("input").unwrap()))].into(),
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
