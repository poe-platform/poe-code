use safe_bash_rust::Shell;

#[test]
fn sqlite_partial_unique_index_preserves_rows_outside_predicate() {
    for rows in [
        "(1,'x',1),(2,'x',0),(3,'x',NULL)",
        "(1,'x',0),(2,'x',NULL),(3,'x',1)",
    ] {
        for reopen in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let schema = "CREATE TABLE t(id INTEGER PRIMARY KEY, code TEXT, active INT); CREATE UNIQUE INDEX idx ON t(code) WHERE active=1;";
            if reopen {
                let setup = shell.exec(&format!("sqlite3 /db \"{schema}\"")).unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
            }
            let prefix = if reopen { "" } else { schema };
            let result = shell.exec(&format!("sqlite3 /db \"{prefix} INSERT INTO t VALUES{rows};\"\nprintf 'operation=%s\\n' \"$?\"\nsqlite3 /db 'SELECT id,code,active FROM t ORDER BY id;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "", "{result:?}");
            let expected = if rows.starts_with("(1,'x',1)") {
                "operation=0\n1|x|1\n2|x|0\n3|x|\n"
            } else {
                "operation=0\n1|x|0\n2|x|\n3|x|1\n"
            };
            assert_eq!(result.stdout, expected, "reopen={reopen}");
        }
    }
}

#[test]
fn sqlite_partial_unique_index_creation_filters_existing_rows() {
    for (rows, succeeds) in [
        ("('Ada',1),('ADA',0),('ada',NULL)", true),
        ("('Ada',1),('ADA',1)", false),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"CREATE TABLE t(code,active); INSERT INTO t VALUES{rows};\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec("sqlite3 /db 'CREATE UNIQUE INDEX idx ON t(lower(code)) WHERE(active=1);'")
            .unwrap();
        assert_eq!(result.exit_code == 0, succeeds, "{result:?}");
        let stored = shell.exec("sqlite3 /db \"SELECT code,active FROM t; SELECT name FROM sqlite_master WHERE type='index';\"").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(
            stored.stdout,
            if succeeds {
                "Ada|1\nADA|0\nada|\nidx\n"
            } else {
                "Ada|1\nADA|1\n"
            }
        );
    }
}

#[test]
fn sqlite_partial_unique_index_conflicts_roll_back_statement_after_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER PRIMARY KEY,code,active); CREATE UNIQUE INDEX idx ON t(code) WHERE active=1; INSERT INTO t VALUES(1,'x',0),(2,'x',1);\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for statement in [
        "INSERT INTO t VALUES(3,'y',1),(4,'x',1)",
        "UPDATE t SET active=1 WHERE id=1",
        "INSERT INTO t VALUES(1,'x',1) ON CONFLICT(id) DO UPDATE SET active=excluded.active",
    ] {
        let result = shell
            .exec(&format!("sqlite3 /db \"{statement};\""))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{statement}: {result:?}");
        assert!(
            result.stderr.contains("UNIQUE constraint failed: t.code"),
            "{result:?}"
        );
        let stored = shell
            .exec("sqlite3 /db 'SELECT id,code,active FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "1|x|0\n2|x|1\n", "{statement}");
    }
}

#[test]
fn sqlite_partial_unique_index_conflict_actions_preserve_excluded_rows() {
    for (action, expected) in [
        (
            "INSERT OR IGNORE INTO t VALUES(3,'x',1),(4,'x',0)",
            "1|x|0\n2|x|1\n4|x|0\n",
        ),
        (
            "INSERT OR REPLACE INTO t VALUES(3,'x',1),(4,'x',0)",
            "1|x|0\n3|x|1\n4|x|0\n",
        ),
        (
            "INSERT INTO t VALUES(3,'x',1),(4,'x',0) ON CONFLICT DO UPDATE SET active=0",
            "1|x|0\n2|x|0\n4|x|0\n",
        ),
        ("UPDATE OR REPLACE t SET active=1 WHERE id=1", "1|x|1\n"),
        (
            "UPDATE t SET active=0 WHERE id=2; UPDATE t SET active=1 WHERE id=1",
            "1|x|1\n2|x|0\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER PRIMARY KEY,code,active); CREATE UNIQUE INDEX idx ON t(code) WHERE active=1; INSERT INTO t VALUES(1,'x',0),(2,'x',1);\"").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db \"{action};\"")).unwrap();
        assert_eq!(result.exit_code, 0, "{action}: {result:?}");
        assert_eq!(result.stderr, "");
        let stored = shell
            .exec("sqlite3 /db 'SELECT id,code,active FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, expected, "{action}");
    }
}
