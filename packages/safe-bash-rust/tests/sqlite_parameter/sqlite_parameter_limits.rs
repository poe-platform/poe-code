use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_parameter_limits_validate_before_execution() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/parameter-limit-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let mut failures = Vec::new();
    for item in cases {
        let get = |key| {
            let Value::String(value) = item.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(get("sql")),
                    ..Default::default()
                },
            )
            .unwrap();
        if result.exit_code != i32::from(!get("stderr").is_empty())
            || result.stdout != get("stdout")
            || result.stderr != get("stderr")
            || result.used_typescript_bridge
        {
            failures.push(format!("{}: {result:?}", get("name")));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
