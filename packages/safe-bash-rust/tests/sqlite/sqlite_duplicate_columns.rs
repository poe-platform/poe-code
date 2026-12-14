use safe_bash_rust::Shell;

#[test]
fn duplicate_alter_columns_leave_a_readable_database() {
    for alteration in [
        "RENAME COLUMN old TO kept",
        "RENAME COLUMN OLD TO KePt",
        "RENAME COLUMN old TO \"kept\"",
        "ADD COLUMN kept INT",
        "ADD COLUMN KePt INT DEFAULT 7",
        "ADD \"kept\" TEXT",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,old INT,kept INT); INSERT INTO t VALUES(1,45,99); CREATE VIEW v AS SELECT old,kept FROM t;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db 'INSERT INTO t VALUES(2,46,100); ALTER TABLE t {alteration}; DELETE FROM t;'")).unwrap();
        assert_eq!(result.exit_code, 1, "{alteration}: {result:?}");
        assert!(
            result.stderr.contains("duplicate column name:"),
            "{result:?}"
        );
        let rows = shell
            .exec("sqlite3 /db 'SELECT * FROM t; SELECT * FROM v;'")
            .unwrap();
        assert_eq!(rows.exit_code, 0, "{rows:?}");
        assert_eq!(rows.stdout, "1|45|99\n2|46|100\n45|99\n46|100\n");
    }
}

#[test]
fn renaming_a_column_to_itself_or_changing_its_case_is_valid() {
    for name in ["old", "OLD"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE t(old INT,kept INT); INSERT INTO t VALUES(45,99); ALTER TABLE t RENAME COLUMN old TO {name}; SELECT * FROM t;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "45|99\n");
    }
}
