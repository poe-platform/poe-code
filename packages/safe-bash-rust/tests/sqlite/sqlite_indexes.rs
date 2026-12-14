use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn indexes_preserve_schema_identity_and_filter_table_patterns() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/indexes-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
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
                    stdin: Some(get("sql")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{}",
            get("name")
        );
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        assert!(!result.used_typescript_bridge);
    }
}
