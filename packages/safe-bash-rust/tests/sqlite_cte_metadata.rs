use safe_bash_rust::Shell;

#[test]
fn cte_metadata_survives_views_and_binary_reopen() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(r#"
sqlite3 cte.db "CREATE TABLE source(n TEXT COLLATE NOCASE); INSERT INTO source VALUES('Ada'),('Bob'),('42'); CREATE VIEW v AS WITH c(x) AS (SELECT n FROM source), d AS (SELECT x AS n FROM c) SELECT n FROM d;"
sqlite3 cte.db "SELECT n IS NOT DISTINCT FROM 'ADA', n IS NOT DISTINCT FROM 42, +n IS NOT DISTINCT FROM 42 FROM v; SELECT n FROM v WHERE n = 'ADA'; SELECT n FROM v WHERE n = 42; WITH c AS (SELECT +n AS n FROM source) SELECT n IS NOT DISTINCT FROM 42, n IS NOT DISTINCT FROM 'ADA' FROM c;"
"#).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "1|0|0\n0|0|0\n0|1|0\nAda\n42\n0|1\n0|0\n0|0\n"
    );
}

#[test]
fn cte_metadata_preserves_declared_affinity_and_collation() {
    for (declaration, value, comparison) in [
        ("INTEGER", "1", "'01'"),
        ("TEXT", "'1'", "1"),
        ("TEXT COLLATE RTRIM", "'a '", "'a'"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(r#"sqlite3 :memory: "CREATE TABLE source(n {declaration}); INSERT INTO source VALUES({value}); WITH c(x) AS (SELECT n AS renamed FROM source) SELECT q.x IS NOT DISTINCT FROM {comparison} FROM c AS q WHERE q.x = {comparison};""#)).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "1\n", "{declaration}");
    }
}

#[test]
fn view_guards_end_after_each_evaluation() {
    for (sql, expected, error) in [
        (
            "CREATE VIEW v AS SELECT 7 AS n; SELECT n FROM v; SELECT n FROM v; SELECT a.n,b.n FROM v a JOIN v b;",
            "7\n7\n7|7\n",
            "",
        ),
        (
            // A preparation error skips the rest of its stdin line.
            "CREATE VIEW v AS SELECT n FROM t;\nSELECT * FROM v;\nCREATE TABLE t(n);\nINSERT INTO t VALUES(7);\nSELECT * FROM v;",
            "7\n",
            "no such table: t",
        ),
        (
            "CREATE VIEW v AS SELECT * FROM v; SELECT * FROM v;",
            "",
            "circularly defined",
        ),
        (
            "CREATE VIEW v AS SELECT * FROM w; CREATE VIEW w AS SELECT * FROM v; SELECT * FROM v;",
            "",
            "circularly defined",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 :memory:",
                safe_bash_rust::ExecOptions {
                    stdin: Some(sql.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.stdout, expected, "{sql}: {result:?}");
        assert_eq!(
            result.exit_code,
            i32::from(!error.is_empty()),
            "{sql}: {result:?}"
        );
        if error.is_empty() {
            assert_eq!(result.stderr, "");
        } else {
            assert!(result.stderr.contains(error), "{sql}: {result:?}");
        }
        if error == "no such table: t" {
            assert!(!result.stderr.contains("circularly"));
        }
        assert!(!result.used_typescript_bridge);
    }
}
