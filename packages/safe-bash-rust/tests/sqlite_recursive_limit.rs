use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn recursive_cte_limits_match_sqlite() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/recursive-limit-cases.json"),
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

#[test]
fn recursive_limits_preserve_schema_validation_and_iteration_bound() {
    for (query, error) in [
        (
            "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT missing FROM t LIMIT 0) SELECT n FROM t",
            "no such column",
        ),
        (
            "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n,n FROM t LIMIT 0) SELECT n FROM t",
            "same number of result columns",
        ),
        (
            "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n,n FROM t LIMIT 1) SELECT n FROM t",
            "same number of result columns",
        ),
        (
            "WITH RECURSIVE t(n,m) AS (SELECT 1 UNION ALL SELECT n+1 FROM t LIMIT 0) SELECT n FROM t",
            "values for 2 columns",
        ),
        (
            "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t LIMIT -1) SELECT n FROM t",
            "iteration limit exceeded",
        ),
        (
            "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t LIMIT 1 OFFSET 1000) SELECT n FROM t",
            "iteration limit exceeded",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(query.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{query}: {result:?}");
        assert!(result.stderr.contains(error), "{query}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn recursive_limit_view_prepares_and_reopens() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE VIEW v AS WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t LIMIT 2 OFFSET 3) SELECT n FROM t; SELECT * FROM v;'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "4\n5\n");
    let result = shell.exec("sqlite3 /db 'SELECT * FROM v;'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "4\n5\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn quoted_recursive_cte_name_is_not_a_keyword() {
    for prefix in ["WITH", "WITH RECURSIVE"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
            stdin: Some(format!("{prefix} \"recursive\"(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM \"recursive\" LIMIT 2) SELECT n FROM \"recursive\";")),
            ..Default::default()
        }).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "1\n2\n");
        assert!(!result.used_typescript_bridge);
    }
}
