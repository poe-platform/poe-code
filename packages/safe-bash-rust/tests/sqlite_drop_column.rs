use safe_bash_rust::Shell;

#[test]
fn drop_key_columns_preserves_persisted_rows_and_schema() {
    for (definition, column, kind) in [
        ("id INTEGER PRIMARY KEY, code TEXT", "id", "PRIMARY KEY"),
        ("id INTEGER, code TEXT PRIMARY KEY", "code", "PRIMARY KEY"),
        (
            "id INTEGER, code TEXT, PRIMARY KEY(id, code)",
            "id",
            "PRIMARY KEY",
        ),
        (
            "id INTEGER, code TEXT, CONSTRAINT pk PRIMARY KEY(id, code)",
            "code",
            "PRIMARY KEY",
        ),
        ("id INTEGER, code TEXT UNIQUE", "code", "UNIQUE"),
        ("id INTEGER, code TEXT, UNIQUE(id, code)", "id", "UNIQUE"),
        (
            "id INTEGER, code TEXT, CONSTRAINT uq UNIQUE(id, code)",
            "code",
            "UNIQUE",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"CREATE TABLE t({definition}); INSERT INTO t VALUES(3,'one');\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{definition}: {setup:?}");
        let schema = shell.exec("sqlite3 /db .schema").unwrap();
        let column = column.to_ascii_uppercase();
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'ALTER TABLE t DROP COLUMN {column};'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{definition}: {result:?}");
        assert_eq!(
            result.stderr,
            format!("Error: in prepare, cannot drop {kind} column: \"{column}\"\n")
        );
        let stored = shell.exec("sqlite3 /db 'SELECT * FROM t;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "3|one\n", "{definition}");
        assert_eq!(
            shell.exec("sqlite3 /db .schema").unwrap().stdout,
            schema.stdout,
            "{definition}"
        );
    }
}

#[test]
fn drop_ordinary_column_still_persists_remaining_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER, code TEXT); INSERT INTO t VALUES(3,'one'); ALTER TABLE t DROP COLUMN code;\"").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let stored = shell.exec("sqlite3 /db 'SELECT * FROM t;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "3\n");
}
