use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_json_remove_root_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/json-remove-root-cases.json"),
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
            "sqlite3 {}",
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
    for path in ["'$'", "NULL"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 -quote :memory:",
                ExecOptions {
                    stdin: Some(format!(
                        "SELECT json_remove('[1,2]',{path},abs(-9223372036854775808));"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("integer overflow"), "{result:?}");
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
