use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_aggregate_alias_preserves_values_and_headers() {
    for alias in [
        "total",
        "AS total",
        "\"total\"",
        "`total`",
        "[total]",
        "'total'",
    ] {
        for (query, expected) in [
            (
                format!("SELECT id,SUM(qty) {alias} FROM t GROUP BY id"),
                "id|total\n1|12\n",
            ),
            (format!("SELECT SUM(qty) {alias} FROM t"), "total\n12\n"),
            (
                format!("SELECT SUM(qty) + 1 {alias} FROM t GROUP BY id"),
                "total\n13\n",
            ),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec_with_options(
                &format!("sqlite3 -header :memory: <<'SQL'\nCREATE TABLE t(id INT,qty INT); INSERT INTO t VALUES(1,3),(1,9); {query};\nSQL"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                    ..Default::default()
                },
            ).unwrap();
            assert_eq!(result.exit_code, 0, "{query}: {result:?}");
            assert_eq!(result.stderr, "", "{query}");
            assert_eq!(result.stdout, expected, "{query}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn sqlite_aggregate_alias_remains_numeric_in_exports_and_ordering() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 -json :memory: 'CREATE TABLE t(id,qty); INSERT INTO t VALUES(1,3),(1,9),(2,20); SELECT id,SUM(qty) total FROM t GROUP BY id HAVING total>10 ORDER BY total DESC;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "[{\"id\":2,\"total\":20},\n{\"id\":1,\"total\":12}]\n"
    );
}

#[test]
fn sqlite_unaliased_aggregate_expressions_keep_their_column_names() {
    for expression in [
        "SUM(qty) + id",
        "SUM(qty) IS NULL",
        "SUM(qty) BETWEEN 1 AND 20",
        "SUM(qty) COLLATE BINARY",
        "CASE WHEN SUM(qty)>0 THEN 1 ELSE 0 END",
        "CAST(SUM(qty) AS INTEGER)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 -header :memory: 'CREATE TABLE t(id,qty); INSERT INTO t VALUES(1,3),(1,9); SELECT {expression} FROM t GROUP BY id;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout.lines().next(),
            Some(expression),
            "{expression}"
        );
    }
}

#[test]
fn csvsql_aggregate_alias_preserves_values_and_headers() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("printf 'id,qty\\n1,3\\n1,9\\n' | csvsql --query 'SELECT id,SUM(qty) total FROM stdin GROUP BY id'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "id,total\n1,12.0\n");
}
