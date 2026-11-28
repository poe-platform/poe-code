use safe_bash_rust::Shell;

#[test]
fn sqlite_rename_column_preserves_persisted_audit_trigger() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,v INT); CREATE TABLE history(n); INSERT INTO t VALUES(1,3); CREATE TRIGGER ar AFTER UPDATE OF v ON t BEGIN INSERT INTO history VALUES(NEW.v); END;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE t RENAME COLUMN v TO n; UPDATE t SET n=9;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell
        .exec("sqlite3 /db 'SELECT n FROM history; UPDATE t SET n=12; SELECT n FROM history;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "9\n9\n12\n");
}

#[test]
fn sqlite_rename_column_preserves_trigger_conditions_and_unrelated_names() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(v,v2); CREATE TABLE other(v); CREATE TABLE history(v); INSERT INTO t VALUES(3,7); INSERT INTO other VALUES(1); CREATE TRIGGER ar AFTER UPDATE OF V,v2 ON t WHEN NEW.v>OLD.v BEGIN INSERT INTO history(v) VALUES(OLD.v || ':' || NEW.V || ':' || NEW.v2 || ':NEW.v'); END; CREATE TRIGGER other_ar AFTER UPDATE OF v ON other BEGIN INSERT INTO history(v) VALUES(NEW.v); END;\nSQL").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE T RENAME COLUMN V TO n; UPDATE t SET n=9;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell.exec("sqlite3 /db 'UPDATE t SET n=8; UPDATE t SET n=10; UPDATE other SET v=42; SELECT v FROM history;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "3:9:7:NEW.v\n8:10:7:NEW.v\n42\n");
}

#[test]
fn sqlite_rename_column_trigger_changes_roll_back() {
    for transaction in [
        "BEGIN; ALTER TABLE t RENAME COLUMN v TO n; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE t RENAME COLUMN v TO n; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(v); CREATE TABLE history(n); INSERT INTO t VALUES(3); CREATE TRIGGER ar AFTER UPDATE OF v ON t BEGIN INSERT INTO history VALUES(NEW.v); END;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let rolled_back = shell.exec(&format!("sqlite3 /db '{transaction}'")).unwrap();
        assert_eq!(rolled_back.exit_code, 0, "{rolled_back:?}");
        let stored = shell
            .exec("sqlite3 /db 'UPDATE t SET v=9; SELECT n FROM history;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "9\n");
    }
}
