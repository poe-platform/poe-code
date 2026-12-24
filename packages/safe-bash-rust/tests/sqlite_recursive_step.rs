use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn recursive_row_steps_preserve_expression_and_queue_semantics() {
    for (sql, expected) in [
        (
            "WITH RECURSIVE n(x,y) AS (VALUES(1,2) UNION ALL SELECT a.y AS next, a.x+a.y FROM n AS a WHERE a.x<5) SELECT x,y FROM n",
            "1|2\n2|3\n3|5\n5|8\n",
        ),
        (
            "WITH RECURSIVE n(x) AS (VALUES(1),(3) UNION ALL SELECT x+1 FROM n WHERE x<4 ORDER BY 1 DESC LIMIT 4 OFFSET 1) SELECT x FROM n",
            "4\n1\n2\n3\n",
        ),
        (
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION SELECT x FROM n) SELECT x FROM n",
            "1\n",
        ),
        (
            "WITH RECURSIVE n(x,y) AS (VALUES(1,'a') UNION ALL SELECT x+1, upper(y)||'b' FROM n WHERE x<3) SELECT x,y,typeof(y) FROM n",
            "1|a|text\n2|Ab|text\n3|ABb|text\n",
        ),
        (
            "WITH RECURSIVE n(x) AS (VALUES(NULL) UNION ALL SELECT x+1 FROM n WHERE x<3) SELECT typeof(x) FROM n",
            "null\n",
        ),
        (
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT (SELECT x+1) FROM n WHERE x<3) SELECT x FROM n",
            "1\n2\n3\n",
        ),
        (
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT n.x+t.y FROM n JOIN (SELECT 1 AS y) AS t WHERE n.x<3) SELECT x FROM n",
            "1\n2\n3\n",
        ),
        (
            "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT * FROM n LIMIT 3) SELECT x FROM n",
            "1\n1\n1\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(sql.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{sql}");
        assert_eq!(result.stdout, expected, "{sql}");
        assert!(!result.used_typescript_bridge);
    }
}
