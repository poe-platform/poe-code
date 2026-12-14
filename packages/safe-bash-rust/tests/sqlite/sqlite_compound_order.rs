use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

// Expected output recorded with SQLite 3.45.1; no native executable is needed.
#[test]
fn compound_order_matches_recorded_sqlite_results() {
    let fixture = json::parse(
        include_bytes!("sqlite_compound_order.json"),
        Default::default(),
    )
    .unwrap();
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let setup = string(fixture.get("setup").unwrap());
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!("cases")
    };
    let mut failures = Vec::new();
    for case in cases {
        let sql = string(case.get("sql").unwrap());
        let expected = string(case.get("stdout").unwrap());
        for reopen in [false, true] {
            for stdin in [false, true] {
                let (mut shell, _) = Shell::with_memory_fs();
                let (database, query) = if reopen {
                    let result = shell.exec(&format!("sqlite3 /db '{setup}'")).unwrap();
                    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                    ("/db", sql.clone())
                } else {
                    (":memory:", format!("{setup} {sql}"))
                };
                let result = if stdin {
                    shell.exec_with_options(
                        &format!("sqlite3 {database}"),
                        ExecOptions {
                            stdin: Some(query),
                            ..Default::default()
                        },
                    )
                } else {
                    shell.exec(&format!(
                        "sqlite3 {database} '{}'",
                        query.replace('\'', "'\"'\"'")
                    ))
                }
                .unwrap();
                if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
                    failures.push(format!(
                        "{sql} reopen={reopen} stdin={stdin}: {result:?}; expected {expected:?}"
                    ));
                }
                assert!(!result.used_typescript_bridge);
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn compound_order_rejects_invalid_keys_even_without_rows() {
    for (order, error) in [
        ("0", "ORDER BY term out of range"),
        ("-1", "ORDER BY term out of range"),
        ("3", "ORDER BY term out of range"),
        ("4294967297", "ORDER BY term out of range"),
        ("1,3", "ORDER BY term out of range"),
        ("missing", "ORDER BY term does not match any column"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: 'CREATE TABLE t(a,b); SELECT a,b FROM t UNION SELECT a,b FROM t ORDER BY {order};'"
        )).unwrap();
        assert_ne!(result.exit_code, 0, "{order}: {result:?}");
        assert!(result.stdout.is_empty(), "{order}: {result:?}");
        assert!(result.stderr.contains(error), "{order}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn compound_order_rejects_mismatched_projection_widths() {
    for operator in ["UNION", "UNION ALL", "INTERSECT", "EXCEPT"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: 'SELECT 2,1 {operator} SELECT 1 ORDER BY 2;'"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{operator}: {result:?}");
        assert!(result.stdout.is_empty(), "{operator}: {result:?}");
        assert!(
            result.stderr.contains("same number of result columns"),
            "{operator}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
