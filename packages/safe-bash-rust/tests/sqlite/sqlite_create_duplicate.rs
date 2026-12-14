use safe_bash_rust::Shell;

#[test]
fn duplicate_create_stops_migration_and_preserves_database() {
    for name in ["t", "T", "\"T\""] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(8);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'BEGIN; DELETE FROM t; CREATE TABLE {name}(n); COMMIT;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{name}: {result:?}");
        assert!(
            result.stderr.contains("table t already exists"),
            "{result:?}"
        );
        let reopened = shell.exec("sqlite3 /db 'SELECT n FROM t;'").unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stdout, "8\n");
    }
}

#[test]
fn duplicate_create_preserves_autocommitted_changes_and_stops_later_statements() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(8); CREATE TABLE t(n); DELETE FROM t;'").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    let reopened = shell.exec("sqlite3 /db 'SELECT n FROM t;'").unwrap();
    assert_eq!(reopened.stdout, "8\n", "{reopened:?}");
}

#[test]
fn create_if_not_exists_allows_transaction_to_commit() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(8); BEGIN; DELETE FROM t; CREATE TABLE IF NOT EXISTS T(other); INSERT INTO t(n) VALUES(9); COMMIT;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let reopened = shell.exec("sqlite3 /db 'SELECT n FROM t;'").unwrap();
    assert_eq!(reopened.stdout, "9\n", "{reopened:?}");
}
