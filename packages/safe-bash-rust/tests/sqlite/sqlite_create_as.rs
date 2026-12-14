use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_create_as_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/create-as-cases.json"),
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
        let input = string(item.get("input").unwrap());
        let mut segments = input.split(".open /ctas.db\n");
        let mut result = shell.exec_with_options(&command, ExecOptions {
            stdin: Some(segments.next().unwrap().into()),
            ..Default::default()
        }).unwrap();
        assert!(!result.used_typescript_bridge);
        if let Some(after) = segments.next() {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            let reopened = shell.exec_with_options("sqlite3 /ctas.db", ExecOptions {
                stdin: Some(after.into()),
                ..Default::default()
            }).unwrap();
            result.stdout.push_str(&reopened.stdout);
            result.stderr = reopened.stderr;
            result.exit_code = reopened.exit_code;
            assert!(!reopened.used_typescript_bridge);
        }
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
