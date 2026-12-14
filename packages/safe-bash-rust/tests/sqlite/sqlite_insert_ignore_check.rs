use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_insert_ignore_check_preserves_valid_batch_rows() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            r#"sqlite3 records.db 'CREATE TABLE t(k INTEGER PRIMARY KEY,qty INT CHECK(qty>=0)); INSERT OR IGNORE INTO t VALUES(1,3),(2,-1),(3,5);'
printf 'operation=%s\n' "$?"
sqlite3 records.db 'SELECT k,qty FROM t ORDER BY k;'"#,
            ExecOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.stdout, "operation=0\n1|3\n3|5\n", "{result:?}");
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
}

#[test]
fn sqlite_insert_ignore_check_returns_and_triggers_only_valid_rows() {
    for input in [
        "VALUES(1,3),(2,-1),(3,5),(4,NULL)",
        "SELECT 1,3 UNION ALL SELECT 2,-1 UNION ALL SELECT 3,5 UNION ALL SELECT 4,NULL",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(k INTEGER PRIMARY KEY,qty INT, CHECK(qty>=0)); CREATE TABLE audit(k); CREATE TRIGGER inserted AFTER INSERT ON t BEGIN INSERT INTO audit VALUES(NEW.k); END;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'INSERT OR IGNORE INTO t {input} RETURNING k;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "1\n3\n4\n", "{input}");
        let stored = shell
            .exec("sqlite3 /db 'SELECT k,qty FROM t ORDER BY k; SELECT k FROM audit ORDER BY k;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stderr, "");
        assert_eq!(stored.stdout, "1|3\n3|5\n4|\n1\n3\n4\n", "{input}");
    }
}

#[test]
fn sqlite_insert_check_still_aborts_without_ignore() {
    for insert in ["INSERT", "INSERT OR REPLACE"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec("sqlite3 /db 'CREATE TABLE t(k INTEGER PRIMARY KEY,qty INT CHECK(qty>=0)); INSERT INTO t VALUES(9,9);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 /db '{insert} INTO t VALUES(1,3),(2,-1),(3,5) RETURNING k;'"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{insert}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.contains("CHECK constraint failed"),
            "{result:?}"
        );
        let stored = shell
            .exec("sqlite3 /db 'SELECT k,qty FROM t ORDER BY k;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "9|9\n", "{insert}");
    }
}
