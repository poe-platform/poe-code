use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn no_from_where_matches_sqlite() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/no-from-where-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let mut failures = Vec::new();
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("expected string")
            };
            String::from_utf16(value).unwrap()
        };
        let sql = get("sql");
        let error = get("error");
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
        if result.exit_code != i32::from(!error.is_empty())
            || result.stdout != get("stdout")
            || if error.is_empty() {
                !result.stderr.is_empty()
            } else {
                !result.stderr.contains(&error)
            }
            || result.used_typescript_bridge
        {
            failures.push(format!("{sql}: {result:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
