use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_length_matches_native() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/length-cases.json"),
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
            failures.push(format!(
                "{command} on {:?}: {result:?}, expected {expected:?}",
                string(item.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_length_keeps_character_and_numeric_semantics() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("jq -cn '[\"é😀\", -123, null, [1,2], {a:1}] | map(length)'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "[2,123,0,2,1]\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let boolean = shell.exec("jq -n 'true | length'").unwrap();
    assert_ne!(boolean.exit_code, 0);
    assert!(boolean.stdout.is_empty());
}
