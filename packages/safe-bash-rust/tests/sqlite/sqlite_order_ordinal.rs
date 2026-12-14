use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn order_positions_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/order-ordinal-cases.json"),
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
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn invalid_order_positions_report_range_errors_even_without_rows() {
    for order in ["0", "-1", "3", "1, 3"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: 'CREATE TABLE t(a,b); SELECT * FROM t ORDER BY {order};'"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result
                .stderr
                .contains("ORDER BY term out of range - should be between 1 and 2"),
            "{result:?}"
        );
    }
}
