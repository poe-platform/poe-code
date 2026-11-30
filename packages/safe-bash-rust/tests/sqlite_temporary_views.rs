use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn temporary_views_have_connection_local_schema_and_lookup() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/temporary-view-cases.json"),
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
        let error = get("error");
        assert_eq!(
            result.exit_code,
            i32::from(!error.is_empty()),
            "{}: {:?}",
            get("name"),
            result
        );
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        if error.is_empty() {
            assert_eq!(result.stderr, "");
        } else {
            assert!(
                result.stderr.contains(&error),
                "{}: {}",
                get("name"),
                result.stderr
            );
        }
        assert!(!result.used_typescript_bridge);
    }
}
