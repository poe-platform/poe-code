use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_stdin_constraints_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/stdin-constraint-cases.json"),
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
        let sql = string(item.get("sql").unwrap());
        let argument = matches!(item.get("argument"), Some(Value::Bool(true)));
        let command = if argument {
            format!("sqlite3 /db '{}'", sql.replace('\'', "'\\''"))
        } else {
            "sqlite3 /db".into()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(if argument { String::new() } else { sql.clone() }),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(item.get("stdout").unwrap());
        let code = if let Some(Value::Number(code)) = item.get("code") {
            code.to_string().parse::<i32>().unwrap()
        } else {
            0
        };
        let stderr = item.get("stderr").map(string).unwrap_or_default();
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!(
                "{} on {:?}: {result:?}, expected {expected:?}",
                command, sql
            ));
        }
        assert!(!result.used_typescript_bridge);
        let saved = shell
            .exec("sqlite3 /db 'SELECT n FROM t ORDER BY n;'")
            .unwrap();
        assert_eq!(saved.exit_code, 0, "{saved:?}");
        assert_eq!(saved.stdout, string(item.get("rows").unwrap()), "{sql}");
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
