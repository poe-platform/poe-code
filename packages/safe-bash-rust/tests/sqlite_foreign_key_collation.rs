use safe_bash_rust::Shell;

#[test]
fn sqlite_foreign_keys_use_parent_collation_after_reopening() {
    for (parent_type, child_type, parent, child, valid) in [
        ("TEXT COLLATE NOCASE", "TEXT", "'North'", "'north'", true),
        (
            "TEXT COLLATE NOCASE",
            "TEXT COLLATE BINARY",
            "'North'",
            "'north'",
            true,
        ),
        ("TEXT", "TEXT COLLATE NOCASE", "'North'", "'north'", false),
        ("TEXT COLLATE NOCASE", "TEXT", "'Ä'", "'ä'", false),
        ("INTEGER", "TEXT", "7", "'007'", true),
        ("NUMERIC", "TEXT", "100", "'1e2'", true),
        ("TEXT", "INTEGER", "'007'", "7", false),
        ("TEXT", "INTEGER", "'7'", "7", true),
        ("", "TEXT", "7", "'7'", false),
        (
            "TEXT COLLATE NOCASE",
            "BLOB",
            "'North'",
            "X'4E6F727468'",
            false,
        ),
        ("TEXT COLLATE NOCASE", "TEXT", "'North'", "NULL", true),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!(
            "sqlite3 /db <<'SQL'\nCREATE TABLE p(id {parent_type} PRIMARY KEY); CREATE TABLE c(k {child_type} REFERENCES p(id)); INSERT INTO p VALUES({parent});\nSQL"
        )).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let insert = shell
            .exec(&format!(
                "sqlite3 /db <<'SQL'\nPRAGMA foreign_keys=ON; INSERT INTO c VALUES({child});\nSQL"
            ))
            .unwrap();
        let persisted = shell
            .exec("sqlite3 /db 'SELECT count(*) FROM c; PRAGMA foreign_key_check;'")
            .unwrap();
        assert_eq!(
            persisted.stdout,
            if valid { "1\n" } else { "0\n" },
            "{parent_type}: {parent}, {child}: {insert:?}"
        );
        assert_eq!(
            insert.exit_code,
            i32::from(!valid),
            "{parent_type}: {parent}, {child}: {insert:?}"
        );
        assert_eq!(
            insert.stderr,
            if valid {
                ""
            } else {
                "Error: FOREIGN KEY constraint failed\n"
            }
        );
        assert_eq!((persisted.exit_code, persisted.stderr.as_str()), (0, ""));
        if valid {
            let rows = shell.exec("sqlite3 /db 'SELECT k FROM c;'").unwrap();
            let expected = shell
                .exec(&format!("sqlite3 :memory: <<'SQL'\nSELECT {child};\nSQL"))
                .unwrap();
            assert_eq!(rows.stdout, expected.stdout);
        }
    }
}

#[test]
fn sqlite_foreign_keys_apply_each_parent_column_metadata() {
    for deferred in [false, true] {
        let (mut shell, _) = Shell::with_memory_fs();
        let constraint = if deferred {
            "DEFERRABLE INITIALLY DEFERRED"
        } else {
            ""
        };
        let setup = shell.exec(&format!(
            "sqlite3 /db <<'SQL'\nCREATE TABLE p(a TEXT COLLATE NOCASE, b INTEGER, PRIMARY KEY(a,b)); CREATE TABLE c(x TEXT, y TEXT, FOREIGN KEY(x,y) REFERENCES p(a,b) {constraint}); INSERT INTO p VALUES('North',7);\nSQL"
        )).unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let insert = shell.exec("sqlite3 /db <<'SQL'\nPRAGMA foreign_keys=ON; BEGIN; INSERT INTO c VALUES('north','007'); COMMIT;\nSQL").unwrap();
        let rows = shell
            .exec("sqlite3 /db 'SELECT * FROM c; PRAGMA foreign_key_check;'")
            .unwrap();
        assert_eq!(
            rows.stdout, "north|007\n",
            "deferred={deferred}: {insert:?}"
        );
        assert_eq!((insert.exit_code, insert.stderr.as_str()), (0, ""));
        assert_eq!((rows.exit_code, rows.stderr.as_str()), (0, ""));
    }
}

#[test]
fn sqlite_foreign_key_check_uses_parent_collation_and_affinity() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE p(a TEXT COLLATE NOCASE, b INTEGER, PRIMARY KEY(a,b)); CREATE TABLE c(x TEXT, y TEXT, FOREIGN KEY(x,y) REFERENCES p(a,b)); INSERT INTO p VALUES('North',7); INSERT INTO c VALUES('north','007'),('south','007');\nSQL").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let check = shell
        .exec("sqlite3 /db 'PRAGMA foreign_key_check; SELECT * FROM c;'")
        .unwrap();
    assert_eq!(check.stdout, "c|2|p|0\nnorth|007\nsouth|007\n");
    assert_eq!((check.exit_code, check.stderr.as_str()), (0, ""));
}
