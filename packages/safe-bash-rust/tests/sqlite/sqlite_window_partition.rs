use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_window_partition_uses_all_expressions() {
    for (expression, expected) in [
        (
            "count(*) OVER(PARTITION BY acct,day)",
            "1|2\n2|1\n3|1\n4|2\n",
        ),
        (
            "count(*) OVER(PARTITION BY acct, day)",
            "1|2\n2|1\n3|1\n4|2\n",
        ),
        ("count(*) OVER(PARTITION BY acct)", "1|3\n2|3\n3|1\n4|3\n"),
        ("count(*) OVER()", "1|4\n2|4\n3|4\n4|4\n"),
        (
            "1+count(*) OVER(PARTITION BY acct,day)",
            "1|3\n2|2\n3|2\n4|3\n",
        ),
        (
            "row_number() OVER(PARTITION BY acct,day ORDER BY id)",
            "1|1\n2|1\n3|1\n4|2\n",
        ),
        (
            "count(*) OVER(PARTITION BY acct,day ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)",
            "1|2\n2|1\n3|1\n4|2\n",
        ),
        (
            "count(*) OVER(PARTITION BY lower(acct),coalesce(day,0))",
            "1|2\n2|1\n3|1\n4|2\n",
        ),
        (
            "1+count(*) OVER(PARTITION BY lower(acct),coalesce(day,0))",
            "1|3\n2|2\n3|2\n4|3\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE receipts(id INTEGER,acct TEXT,day INTEGER); INSERT INTO receipts VALUES(1,'A',1),(2,'A',2),(3,'B',2),(4,'A',1); SELECT id,{expression} FROM receipts ORDER BY id;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stderr, "", "{expression}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_window_partition_keeps_tuple_boundaries_and_nulls() {
    for columns in ["a,b", "rows,groups", "\"a,b\",\"ORDER BY\""] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE t(id,{columns}); INSERT INTO t VALUES(1,'a,b','c'),(2,'a','b,c'),(3,NULL,''),(4,'',NULL),(5,NULL,''); SELECT id,count(*) OVER(PARTITION BY {columns}) FROM t ORDER BY id;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "1|1\n2|1\n3|2\n4|1\n5|2\n", "{columns}");
    }
}

#[test]
fn sqlite_grouped_window_partition_uses_all_expressions() {
    for partition in ["acct,day", "lower(acct),coalesce(day,0)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE receipts(id,acct,day); INSERT INTO receipts VALUES(1,'A',1),(2,'A',2),(3,'B',2),(4,'A',1); SELECT id,count(*) OVER(PARTITION BY {partition}) FROM receipts GROUP BY id ORDER BY id;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "1|2\n2|1\n3|1\n4|2\n", "{partition}");
    }
}

#[test]
fn sqlite_daily_receipt_counts_persist_after_reopening() {
    let sql = "CREATE TABLE receipts(id INTEGER,acct TEXT,day INTEGER); INSERT INTO receipts VALUES(1,'A',1),(2,'A',2),(3,'B',2); CREATE TABLE daily(id INTEGER,n INTEGER); INSERT INTO daily SELECT id,count(*) OVER(PARTITION BY acct,day) FROM receipts;";
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options(&format!("sqlite3 db <<'SQL'\n{sql}\nSQL\nsqlite3 db 'SELECT id,n FROM daily ORDER BY id; PRAGMA integrity_check;'"), ExecOptions {
        cwd: Some("/".into()),
        env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "1|1\n2|1\n3|1\nok\n");
    assert!(!result.used_typescript_bridge);
}
