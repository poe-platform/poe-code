use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn stored_triggers_resolve_persistent_tables_outside_caller_ctes() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/cte-trigger-cases.json"),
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
    for item in cases {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(string(item.get("setup").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(
                        string(item.get("statement").unwrap())
                            + &string(item.get("check").unwrap()),
                    ),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            string(item.get("stdout").unwrap()),
            "{}",
            string(item.get("name").unwrap())
        );
        assert!(!result.used_typescript_bridge);
    }
}
