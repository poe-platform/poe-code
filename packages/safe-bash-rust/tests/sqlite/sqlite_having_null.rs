use safe_bash_rust::Shell;

#[test]
fn sqlite_having_preserves_unknown_through_negated_group_expressions() {
    // Recorded with SQLite 3.45.1. Empty fields in projections are SQL NULL.
    for (predicate, projection, report) in [
        ("NOT (sum(x)=0)", "99|\n0|0\n1|1\n", "1\n"),
        ("NOT (sum(x)>0 AND count(*)>0)", "99|\n0|1\n1|0\n", "0\n"),
        ("NOT (sum(x)>0 OR count(*)=0)", "99|\n0|1\n1|0\n", "0\n"),
        ("coalesce(NOT (sum(x)=0),0)>0", "99|0\n0|0\n1|1\n", "1\n"),
        (
            "NOT (sum(x)>0 AND count(*)=0)",
            "99|1\n0|1\n1|1\n",
            "99\n0\n1\n",
        ),
        ("NOT (sum(x)>0 OR count(*)>0)", "99|0\n0|0\n1|0\n", ""),
        ("NOT (NOT (sum(x)=0))", "99|\n0|1\n1|0\n", "0\n"),
        ("NOT (sum(x)>0 OR \"1tail\")", "99|0\n0|0\n1|0\n", ""),
        ("NOT (sum(x)>0 AND \"0.5tail\")", "99|\n0|1\n1|0\n", "0\n"),
        ("NOT \"1tail\"", "99|0\n0|0\n1|0\n", ""),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 /having.db 'CREATE TABLE t(x); INSERT INTO t VALUES(NULL),(0),(1); \
             SELECT coalesce(x,99),{predicate} FROM t GROUP BY x ORDER BY x; \
             SELECT coalesce(x,99) FROM t GROUP BY x HAVING {predicate} ORDER BY x;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "", "{predicate}");
        assert_eq!(
            result.stdout,
            format!("{projection}{report}"),
            "{predicate}"
        );
        assert!(!result.used_typescript_bridge);

        let result = shell
            .exec("sqlite3 /having.db 'SELECT coalesce(x,99) FROM t ORDER BY x;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "", "{predicate}");
        assert_eq!(result.stdout, "99\n0\n1\n", "{predicate}");
    }
}

#[test]
fn sqlite_having_not_keeps_non_null_groups() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(
            "sqlite3 :memory: 'CREATE TABLE t(x); INSERT INTO t VALUES(0),(1),(2); \
         SELECT x FROM t GROUP BY x HAVING NOT (sum(x)=0) ORDER BY x;'",
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "1\n2\n");
}
