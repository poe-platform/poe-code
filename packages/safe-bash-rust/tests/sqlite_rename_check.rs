use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_renamed_check_rejects_update_and_preserves_stored_row() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 /db 'CREATE TABLE t(qty INT CHECK(qty >= 0)); INSERT INTO t VALUES(4);' || exit $?\nsqlite3 /db 'ALTER TABLE t RENAME COLUMN qty TO count; UPDATE t SET count=-1;'\nprintf 'operation=%s\\n' \"$?\"\nsqlite3 /db 'SELECT * FROM t;'",
        ExecOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "operation=1\n4\n");
    assert!(
        result.stderr.contains("CHECK constraint failed:"),
        "{result:?}"
    );

    for sql in ["UPDATE t SET count=-2", "INSERT INTO t VALUES(-3)"] {
        let rejected = shell.exec(&format!("sqlite3 /db '{sql}'")).unwrap();
        assert_eq!(rejected.exit_code, 1, "{rejected:?}");
        assert!(rejected.stderr.contains("CHECK constraint failed:"));
        let stored = shell.exec("sqlite3 /db 'SELECT count FROM t'").unwrap();
        assert_eq!(stored.stdout, "4\n");
    }
    let valid = shell
        .exec("sqlite3 /db 'UPDATE t SET count=0; SELECT count FROM t'")
        .unwrap();
    assert_eq!(valid.exit_code, 0, "{valid:?}");
    assert_eq!(valid.stdout, "0\n");
}

#[test]
fn sqlite_renamed_table_check_preserves_other_tokens_after_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(qty INT, qty_extra INT, label TEXT, CHECK (QTY >= 0 AND qty_extra >= qty AND label = 'qty'));\nINSERT INTO t VALUES(4, 9, 'qty');\nALTER TABLE t RENAME COLUMN qty TO count;\nSQL").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    assert_eq!(setup.stderr, "");
    let stored = shell.exec("sqlite3 /db 'SELECT * FROM t'").unwrap();
    assert_eq!(stored.stdout, "4|9|qty\n");
    let schema = shell
        .exec("sqlite3 /db \"SELECT sql FROM sqlite_schema WHERE name='t'\"")
        .unwrap();
    assert!(
        schema
            .stdout
            .contains("CHECK (count >= 0 AND qty_extra >= count AND label = 'qty')"),
        "{schema:?}"
    );
    for update in ["count=-1", "count=10", "qty_extra=3"] {
        let result = shell
            .exec(&format!("sqlite3 /db 'UPDATE t SET {update}'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{update}: {result:?}");
        let stored = shell.exec("sqlite3 /db 'SELECT * FROM t'").unwrap();
        assert_eq!(stored.stdout, "4|9|qty\n");
    }
    let valid = shell
        .exec("sqlite3 /db 'UPDATE t SET count=5; SELECT * FROM t'")
        .unwrap();
    assert_eq!(valid.exit_code, 0, "{valid:?}");
    assert_eq!(valid.stdout, "5|9|qty\n");
}

#[test]
fn sqlite_renamed_check_preserves_function_names_and_quoted_references() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(length INT CHECK(length >= 0 AND length('length') >= `length`));\nINSERT INTO t VALUES(4);\nALTER TABLE t RENAME COLUMN length TO count;\nSQL").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let schema = shell
        .exec("sqlite3 /db \"SELECT sql FROM sqlite_schema WHERE name='t'\"")
        .unwrap();
    assert!(
        schema
            .stdout
            .contains("CHECK (count >= 0 AND length('length') >= `count`)"),
        "{schema:?}"
    );
    for value in [-1, 7] {
        let result = shell
            .exec(&format!("sqlite3 /db 'UPDATE t SET count={value}'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        let stored = shell.exec("sqlite3 /db 'SELECT * FROM t'").unwrap();
        assert_eq!(stored.stdout, "4\n");
    }
}

#[test]
fn renamed_inline_check_preserves_quantity_after_rejected_update() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(
        "sqlite3 db 'CREATE TABLE t(qty INT CHECK(qty >= 0)); INSERT INTO t VALUES(4);' || exit $?\n\
         sqlite3 db 'ALTER TABLE t RENAME COLUMN qty TO count; UPDATE t SET count=-1;'\n\
         printf 'operation=%s\\n' \"$?\"\n\
         sqlite3 db 'SELECT * FROM t;'",
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "operation=1\n4\n");
    assert!(result.stderr.contains("CHECK constraint failed"));
}

#[test]
fn renamed_check_column_does_not_rename_matching_function() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec(
        "sqlite3 db 'CREATE TABLE t(abs INT CHECK(abs >= 0 AND abs(-1)=1)); INSERT INTO t VALUES(4); ALTER TABLE t RENAME COLUMN abs TO qty;'",
    ).unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let invalid = shell.exec("sqlite3 db 'UPDATE t SET qty=-1;'").unwrap();
    assert_ne!(invalid.exit_code, 0, "{invalid:?}");
    let rows = shell.exec("sqlite3 db 'SELECT * FROM t;'").unwrap();
    assert_eq!(rows.stdout, "4\n");
    let valid = shell
        .exec("sqlite3 db 'UPDATE t SET qty=5; SELECT * FROM t;'")
        .unwrap();
    assert_eq!(valid.exit_code, 0, "{valid:?}");
    assert_eq!(valid.stdout, "5\n");
}

#[test]
fn renamed_check_column_rejects_invalid_writes_and_preserves_persisted_rows() {
    for check in [
        "qty >= 0",
        "QTY >= 0",
        "\"qty\" >= 0",
        "qty >= 0 AND qty_extra = 7 AND label = 'qty'",
        "qty >= 0 AND abs(-1) = 1",
    ] {
        for separate_call in [false, true] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = shell.exec(&format!(
                "sqlite3 /test.db \"CREATE TABLE t(qty INT, qty_extra INT, label TEXT, CHECK ({})); INSERT INTO t VALUES(4,7,'qty');\"",
                check.replace('"', "\\\"")
            )).unwrap();
            assert_eq!(setup.exit_code, 0, "{check}: {setup:?}");
            let rename = "ALTER TABLE t RENAME COLUMN qty TO count;";
            if separate_call {
                let result = shell.exec(&format!("sqlite3 /test.db '{rename}'")).unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let result = shell
                .exec(&format!(
                    "sqlite3 /test.db '{} UPDATE t SET count=-1;'",
                    if separate_call { "" } else { rename }
                ))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{check}: {result:?}");
            assert!(
                result.stderr.contains("CHECK constraint failed"),
                "{result:?}"
            );
            let rows = shell.exec("sqlite3 /test.db 'SELECT * FROM t;'").unwrap();
            assert_eq!(rows.stdout, "4|7|qty\n", "{check}: {rows:?}");
            let insert = shell
                .exec("sqlite3 /test.db \"INSERT INTO t VALUES(-2,7,'qty');\"")
                .unwrap();
            assert_ne!(insert.exit_code, 0, "{check}: {insert:?}");
            let valid = shell
                .exec("sqlite3 /test.db 'UPDATE t SET count=5; SELECT * FROM t;'")
                .unwrap();
            assert_eq!(valid.exit_code, 0, "{check}: {valid:?}");
            assert_eq!(valid.stdout, "5|7|qty\n");
        }
    }
}
