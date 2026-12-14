use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_json5_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/json5-cases.json"),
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
        let sql = string(item.get("setup").unwrap()) + &string(item.get("query").unwrap());
        let command = format!("sqlite3 :memory: '{}'", sql.replace('\'', "'\\''"));
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: None,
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
                string(item.get("name").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn sqlite_json5_nesting_limit_and_strict_jq() {
    let (mut shell, _) = Shell::with_memory_fs();
    for depth in [1000, 1001] {
        let document = "[".repeat(depth) + "0" + &"]".repeat(depth);
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: \"SELECT json_valid('{document}',2);\""
            ))
            .unwrap();
        assert_eq!(result.stdout, if depth == 1000 { "1\n" } else { "0\n" });
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }
    let result = shell.exec("printf '%s' '{a:1}' | jq .").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
}
