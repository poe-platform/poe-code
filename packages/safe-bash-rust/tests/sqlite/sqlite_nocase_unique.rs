use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_nocase_unique_rejects_duplicate_product_key_and_preserves_database() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 db \"CREATE TABLE t(id INTEGER PRIMARY KEY, code TEXT COLLATE NOCASE UNIQUE); INSERT INTO t VALUES(1,'part');\" || exit $?\nsqlite3 db \"INSERT INTO t VALUES(2,'PART');\"\nprintf 'operation=%s\\n' \"$?\"\nsqlite3 db 'SELECT id,code FROM t ORDER BY id;'",
        ExecOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "operation=19\n1|part\n");
    assert_eq!(
        result.stderr,
        "Error: stepping, UNIQUE constraint failed: t.code (19)\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn sqlite_unique_keys_use_column_and_explicit_index_collations_after_reopen() {
    for schema in [
        "CREATE TABLE t(code TEXT COLLATE NOCASE UNIQUE)",
        "CREATE TABLE t(code TEXT COLLATE NOCASE, UNIQUE(code))",
        "CREATE TABLE t(code TEXT, UNIQUE(code COLLATE NOCASE DESC))",
        "CREATE TABLE t(code TEXT COLLATE NOCASE PRIMARY KEY)",
        "CREATE TABLE t(code TEXT, PRIMARY KEY(code COLLATE NOCASE))",
        "CREATE TABLE t(code TEXT COLLATE NOCASE); CREATE UNIQUE INDEX idx ON t(code)",
        "CREATE TABLE t(code TEXT); CREATE UNIQUE INDEX idx ON t(code COLLATE NOCASE DESC)",
        "CREATE TABLE t(code TEXT); CREATE UNIQUE INDEX idx ON t(substr(code,1,4) COLLATE NOCASE)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"{schema}; INSERT INTO t VALUES('part');\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{schema}: {setup:?}");
        let result = shell
            .exec("sqlite3 /db \"INSERT INTO t VALUES('other'),('PART');\"")
            .unwrap();
        assert_eq!(result.exit_code, 19, "{schema}: {result:?}");
        assert!(
            result.stderr.contains("UNIQUE constraint failed"),
            "{result:?}"
        );
        let stored = shell.exec("sqlite3 /db 'SELECT code FROM t;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "part\n", "{schema}");
    }
}

#[test]
fn sqlite_unique_collations_preserve_binary_ascii_null_and_composite_keys() {
    for schema in [
        "CREATE TABLE t(code TEXT UNIQUE)",
        "CREATE TABLE t(code TEXT COLLATE NOCASE, UNIQUE(code COLLATE BINARY))",
        "CREATE TABLE t(code TEXT COLLATE NOCASE); CREATE UNIQUE INDEX idx ON t(code COLLATE BINARY)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"{schema}; INSERT INTO t VALUES('part'),('PART');\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{schema}: {setup:?}");
        let stored = shell.exec("sqlite3 /db 'SELECT count(*) FROM t;'").unwrap();
        assert_eq!(stored.stdout, "2\n", "{schema}");
    }
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(code TEXT COLLATE NOCASE, region TEXT, UNIQUE(code,region)); INSERT INTO t VALUES('part','US'),('PART','us'),('Ä','US'),('ä','US'),(NULL,'US'),(NULL,'US'),('01','US'),('1','US');\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let duplicate = shell
        .exec("sqlite3 /db \"INSERT INTO t VALUES('PART','US');\"")
        .unwrap();
    assert_eq!(duplicate.exit_code, 19, "{duplicate:?}");
    let stored = shell.exec("sqlite3 /db 'SELECT count(*) FROM t;'").unwrap();
    assert_eq!(stored.stdout, "8\n");
}

#[test]
fn sqlite_nocase_unique_updates_roll_back_rows() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER PRIMARY KEY, code TEXT COLLATE NOCASE UNIQUE); INSERT INTO t VALUES(1,'part'),(2,'other');\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec("sqlite3 /db \"UPDATE t SET code='PART' WHERE id=2;\"")
        .unwrap();
    assert_eq!(result.exit_code, 19, "{result:?}");
    assert!(result.stderr.contains("UNIQUE constraint failed: t.code"));
    let stored = shell
        .exec("sqlite3 /db 'SELECT id,code FROM t ORDER BY id;'")
        .unwrap();
    assert_eq!(stored.stdout, "1|part\n2|other\n");
}

#[test]
fn sqlite_nocase_unique_conflict_actions_use_matching_row() {
    for (insert, expected) in [
        ("INSERT OR IGNORE INTO t VALUES(2,'PART')", "1|part\n"),
        ("INSERT OR REPLACE INTO t VALUES(2,'PART')", "2|PART\n"),
        (
            "INSERT INTO t VALUES(2,'PART') ON CONFLICT(code) DO UPDATE SET code='updated'",
            "1|updated\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER PRIMARY KEY, code TEXT COLLATE NOCASE UNIQUE); INSERT INTO t VALUES(1,'part');\"").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db \"{insert};\"")).unwrap();
        assert_eq!(result.exit_code, 0, "{insert}: {result:?}");
        let stored = shell
            .exec("sqlite3 /db 'SELECT id,code FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(stored.stdout, expected, "{insert}");
    }
}

#[test]
fn sqlite_nocase_unique_index_creation_rejects_existing_duplicates() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("sqlite3 /db \"CREATE TABLE t(code TEXT); INSERT INTO t VALUES('part'),('PART');\"")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec("sqlite3 /db 'CREATE UNIQUE INDEX idx ON t(code COLLATE NOCASE);'")
        .unwrap();
    assert_eq!(result.exit_code, 19, "{result:?}");
    let stored = shell.exec("sqlite3 /db \"SELECT code FROM t; SELECT name FROM sqlite_master WHERE type='index';\"").unwrap();
    assert_eq!(stored.stdout, "part\nPART\n");
}

#[test]
fn sqlite_upsert_targets_match_collated_constraints() {
    for target in ["code", "code COLLATE NOCASE", "code COLLATE BINARY"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(code TEXT, UNIQUE(code COLLATE NOCASE DESC)); INSERT INTO t VALUES('part');\"").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db \"INSERT INTO t VALUES('PART') ON CONFLICT({target}) DO UPDATE SET code='updated';\"")).unwrap();
        let expected = if target.ends_with("BINARY") {
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains("ON CONFLICT clause does not match"));
            "part\n"
        } else {
            assert_eq!(result.exit_code, 0, "{target}: {result:?}");
            "updated\n"
        };
        let stored = shell.exec("sqlite3 /db 'SELECT code FROM t;'").unwrap();
        assert_eq!(stored.stdout, expected, "{target}");
    }
}

#[test]
fn sqlite_collated_unique_keys_still_prevent_dropping_key_columns() {
    for constraint in ["UNIQUE", "PRIMARY KEY"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let schema = format!(
            "CREATE TABLE t(id INTEGER, code TEXT, {constraint}(code COLLATE NOCASE DESC))"
        );
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"{schema}; INSERT INTO t VALUES(1,'part');\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec("sqlite3 /db 'ALTER TABLE t DROP COLUMN code;'")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{constraint}: {result:?}");
        assert!(
            result
                .stderr
                .contains(&format!("cannot drop {constraint} column")),
            "{result:?}"
        );
        let stored = shell.exec("sqlite3 /db \"SELECT id,code FROM t; SELECT sql FROM sqlite_master WHERE name='t';\"").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, format!("1|part\n{schema}\n"));
    }
}
