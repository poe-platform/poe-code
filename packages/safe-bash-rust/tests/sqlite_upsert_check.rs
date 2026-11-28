use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_upsert_check_failure_preserves_persisted_row() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            r#"sqlite3 db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT CHECK(qty>=0)); INSERT INTO t VALUES(1,9);' || exit $?
sqlite3 db 'INSERT INTO t VALUES(1,5) ON CONFLICT(id) DO UPDATE SET qty=-4;'
printf "operation=%s\n" "$?"
sqlite3 db 'SELECT qty FROM t;'"#,
            ExecOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.stdout, "operation=19\n9\n", "{result:?}");
    assert_eq!(result.exit_code, 0);
    assert_eq!(
        result.stderr,
        "Error: stepping, CHECK constraint failed: qty>=0 (19)\n"
    );
}

#[test]
fn sqlite_upsert_check_aborts_all_statement_rows_and_trigger_writes() {
    for insert in ["INSERT", "INSERT OR IGNORE", "INSERT OR REPLACE"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT, CHECK(qty>=0)); INSERT INTO t VALUES(1,9),(2,8); CREATE TABLE audit(id); CREATE TRIGGER before_change BEFORE UPDATE ON t BEGIN INSERT INTO audit VALUES(NEW.id); END; CREATE TRIGGER after_change AFTER UPDATE ON t BEGIN INSERT INTO audit VALUES(NEW.id); END;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db '{insert} INTO t VALUES(3,7),(2,6),(1,5) ON CONFLICT(id) DO UPDATE SET qty=excluded.qty-6 RETURNING id;'")).unwrap();
        let stored = shell
            .exec("sqlite3 /db 'SELECT id,qty FROM t ORDER BY id; SELECT count(*) FROM audit;'")
            .unwrap();
        assert_eq!(stored.stdout, "1|9\n2|8\n0\n", "{insert}: {result:?}");
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(result.exit_code, 19, "{insert}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "Error: stepping, CHECK constraint failed: qty>=0 (19)\n"
        );
    }
}

#[test]
fn sqlite_upsert_check_validates_generated_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT, remaining INT AS (10-qty) CHECK(remaining>=0)); INSERT INTO t(id,qty) VALUES(1,9);'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec(
            "sqlite3 /db 'INSERT INTO t(id,qty) VALUES(1,5) ON CONFLICT(id) DO UPDATE SET qty=11;'",
        )
        .unwrap();
    let stored = shell
        .exec("sqlite3 /db 'SELECT qty,remaining FROM t;'")
        .unwrap();
    assert_eq!(stored.stdout, "9|1\n", "{result:?}");
    assert_eq!(result.exit_code, 19, "{result:?}");
    assert!(
        result
            .stderr
            .contains("CHECK constraint failed: remaining>=0")
    );
}

#[test]
fn sqlite_upsert_check_allows_valid_updates_and_skipped_conflicts() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT CHECK(qty>=0)); INSERT INTO t VALUES(1,9);'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for statement in [
        "INSERT INTO t VALUES(1,5) ON CONFLICT(id) DO UPDATE SET qty=-4 WHERE excluded.qty<0",
        "INSERT INTO t VALUES(1,5) ON CONFLICT(id) DO NOTHING",
        "INSERT INTO t VALUES(1,5),(2,7) ON CONFLICT(id) DO UPDATE SET qty=excluded.qty",
    ] {
        let result = shell.exec(&format!("sqlite3 /db '{statement}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{statement}: {result:?}");
        assert_eq!(result.stderr, "");
    }
    let stored = shell
        .exec("sqlite3 /db 'SELECT id,qty FROM t ORDER BY id;'")
        .unwrap();
    assert_eq!(stored.stdout, "1|5\n2|7\n");
}

#[test]
fn sqlite_upsert_check_allows_null_results() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY, qty INT CHECK(qty>=0)); INSERT INTO t VALUES(1,9);'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec("sqlite3 /db 'INSERT INTO t VALUES(1,5) ON CONFLICT(id) DO UPDATE SET qty=NULL;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let stored = shell.exec("sqlite3 /db 'SELECT id,qty FROM t;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "1|\n");
}
