use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_parameter_substitution_preserves_sql_tokens() {
    let mut cases = Vec::new();
    for source in [
        include_bytes!("../../../safe-bash-command-sqlite3/src/parameter-token-cases.json").as_slice(),
        include_bytes!("../../../safe-bash-command-sqlite3/src/parameter-name-cases.json").as_slice(),
    ] {
        let Value::Array(items) = json::parse(source, Default::default()).unwrap() else {
            panic!("array")
        };
        cases.extend(items);
    }
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for item in cases {
        let sql = string(item.get("sql").unwrap());
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(sql.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        if result.exit_code != 0
            || result.stdout != string(item.get("stdout").unwrap())
            || !result.stderr.is_empty()
        {
            failures.push(format!(
                "{sql:?}: {result:?}, expected {:?}",
                string(item.get("stdout").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
