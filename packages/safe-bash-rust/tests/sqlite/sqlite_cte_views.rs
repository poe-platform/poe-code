use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn cte_views_match_native_schema_and_rows() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/cte-view-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let string = |value: &Value| {
        let Value::String(s) = value else {
            panic!("string")
        };
        String::from_utf16(s).unwrap()
    };
    let mut failures = Vec::new();
    for case in cases {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(string(case.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(case.get("stdout").unwrap());
        if result.exit_code != 0 || result.stdout != expected || !result.stderr.is_empty() {
            failures.push(format!(
                "{}: {result:?}; expected {expected}",
                string(case.get("name").unwrap())
            ));
        }
        let reopened = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(".schema v\nSELECT * FROM v ORDER BY 1;\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        if reopened.exit_code != 0 || reopened.stdout != expected || !reopened.stderr.is_empty() {
            failures.push(format!(
                "reopen {}: {reopened:?}; expected {expected}",
                string(case.get("name").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
        assert!(!reopened.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
