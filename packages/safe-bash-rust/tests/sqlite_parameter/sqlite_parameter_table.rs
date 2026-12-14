use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_parameter_table_shares_sql_and_transaction_state() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/parameter-table-cases.json"),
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
        if item.get("exitCode") != Some(&Value::Number(f64::from(result.exit_code)))
            || result.stdout != string(item.get("stdout").unwrap())
            || result.stderr != string(item.get("stderr").unwrap())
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
