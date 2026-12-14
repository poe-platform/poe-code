use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_parameter_values_preserve_sql_types() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/parameter-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let mut failures = Vec::new();
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(get("script")),
                    ..Default::default()
                },
            )
            .unwrap();
        if result.exit_code != 0
            || result.stdout != get("stdout")
            || !result.stderr.is_empty()
            || result.used_typescript_bridge
        {
            failures.push(format!(
                "{}: {result:?}, expected {:?}",
                get("name"),
                get("stdout")
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
