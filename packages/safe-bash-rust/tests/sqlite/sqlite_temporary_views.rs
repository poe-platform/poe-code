use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn temporary_views_have_connection_local_schema_and_lookup() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/temporary-view-cases.json"),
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

#[test]
fn saving_and_reopening_omits_temporary_views() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 /db", ExecOptions {
        stdin: Some("CREATE VIEW kept AS SELECT 7 AS x; CREATE TEMP VIEW hidden AS SELECT 42 AS x;\n.save /saved\n.backup /backup\n.dump\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(result.stdout.contains("CREATE VIEW kept"));
    assert!(!result.stdout.contains("hidden"));
    for path in ["/db", "/saved", "/backup"] {
        let result = shell.exec_with_options(&format!("sqlite3 {path}"), ExecOptions {
            stdin: Some("SELECT name FROM main.sqlite_schema; SELECT count(*) FROM temp.sqlite_schema; SELECT * FROM kept;".into()),
            ..Default::default()
        }).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "kept\n0\n7\n", ""),
            "{path}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
