use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn aggregate_order_matches_recorded_sqlite_results() {
    // Recorded SQLite 3.50.4 results; no reference executable is needed in CI.
    for (query, expected) in [
        (
            "WITH t(x) AS (VALUES(3),(1),(2)) SELECT group_concat(x ORDER BY x DESC) FROM t;",
            "3,2,1\n",
        ),
        (
            "WITH t(x) AS (VALUES(3),(1),(2)) SELECT group_concat(x ORDER BY x),group_concat(x) FROM t;",
            "1,2,3|3,1,2\n",
        ),
        (
            "WITH t(x,k) AS (VALUES('a',2),('b',1),('c',1)) SELECT group_concat(x, ':' ORDER BY k ASC,x DESC) FROM t;",
            "c:b:a\n",
        ),
        (
            "WITH t(x,k) AS (VALUES('a',NULL),('b',2),('c',1)) SELECT group_concat(x ORDER BY k NULLS LAST),group_concat(x ORDER BY k DESC NULLS FIRST) FROM t;",
            "c,b,a|a,b,c\n",
        ),
        (
            "WITH t(x) AS (VALUES(3),(1),(2),(2),(NULL)) SELECT group_concat(DISTINCT x ORDER BY x DESC) FILTER (WHERE x>1) FROM t;",
            "3,2\n",
        ),
        (
            "WITH t(g,x) AS (VALUES('b',2),('a',3),('a',1),('b',4)) SELECT g,group_concat(x ORDER BY x DESC) FROM t GROUP BY g ORDER BY g;",
            "a|3,1\nb|4,2\n",
        ),
        (
            "WITH t(x) AS (VALUES(3),(1),(2)) SELECT json_group_array(x ORDER BY x DESC),sum(x ORDER BY x),count(x ORDER BY x DESC) FROM t;",
            "[3,2,1]|6|3\n",
        ),
        (
            "WITH t(x) AS (VALUES(3),(1),(2)) SELECT group_concat(x ORDER BY 1),group_concat(x ORDER BY abs(x-2),x DESC) FROM t;",
            "3,1,2|2,3,1\n",
        ),
        (
            "WITH t(x) AS (VALUES(' ORDER BY '),('z')) SELECT group_concat(x, ' ORDER BY ' ORDER BY x DESC) FROM t;",
            "z ORDER BY  ORDER BY \n",
        ),
        (
            "WITH t(x) AS (VALUES(3),(1),(2)) SELECT group_concat(x order\nby x desc) FILTER (WHERE x>9) FROM t;",
            "\n",
        ),
        (
            "WITH t(x,k) AS (VALUES('a',3),('b',2),('a',1)) SELECT group_concat(DISTINCT x ORDER BY k) FROM t;",
            "b,a\n",
        ),
        (
            "WITH t(x) AS (VALUES(3),(1),(2)) SELECT x,min(x ORDER BY x DESC,x) FROM t;",
            "1|1\n",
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
        assert_eq!(result.exit_code, 0, "{query}: {result:?}");
        assert_eq!(result.stderr, "", "{query}");
        assert_eq!(result.stdout, expected, "{query}");
        assert!(!result.used_typescript_bridge, "{query}");
    }
}
