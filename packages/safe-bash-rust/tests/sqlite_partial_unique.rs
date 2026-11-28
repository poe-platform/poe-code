use safe_bash_rust::Shell;

#[test]
fn partial_unique_insert_checks_both_rows_after_reopening() {
    for values in ["(1,'x',1),(2,'x',0)", "(1,'x',0),(2,'x',1)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,code,active);CREATE UNIQUE INDEX idx ON t(code) WHERE active=1;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!(
                "sqlite3 /db \"INSERT INTO t VALUES{values},(3,'x',NULL);\""
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let result = shell
            .exec("sqlite3 /db \"INSERT INTO t VALUES(4,'y',1),(5,'x',1);\"")
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        let stored = shell
            .exec("sqlite3 /db 'SELECT id,code,active FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(
            stored.stdout,
            if values.starts_with("(1,'x',1)") {
                "1|x|1\n2|x|0\n3|x|\n"
            } else {
                "1|x|0\n2|x|1\n3|x|\n"
            },
            "{stored:?}"
        );
    }
}

#[test]
fn partial_unique_creation_filters_existing_rows() {
    for (values, succeeds) in [
        ("('x',1),('x',0),('x',NULL)", true),
        ("('x',1),('x',1)", false),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"CREATE TABLE t(code,active);INSERT INTO t VALUES{values};\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec("sqlite3 /db 'CREATE UNIQUE INDEX idx ON t(lower(code)) WHERE active=1;'")
            .unwrap();
        assert_eq!(result.exit_code == 0, succeeds, "{result:?}");
        let stored = shell.exec("sqlite3 /db \"SELECT name FROM sqlite_master WHERE type='index';SELECT count(*) FROM t;\"").unwrap();
        assert_eq!(
            stored.stdout,
            if succeeds { "idx\n3\n" } else { "2\n" },
            "{stored:?}"
        );
    }
}

#[test]
fn partial_unique_updates_and_conflict_actions_preserve_excluded_rows() {
    for (operation, succeeds, expected) in [
        ("UPDATE t SET active=1 WHERE id=2", false, "1|x|1\n2|x|0\n"),
        ("UPDATE t SET code='x' WHERE id=2", true, "1|x|1\n2|x|0\n"),
        (
            "UPDATE t SET active=0 WHERE id=1;UPDATE t SET active=1 WHERE id=2",
            true,
            "1|x|0\n2|x|1\n",
        ),
        (
            "INSERT OR REPLACE INTO t VALUES(3,'x',1)",
            true,
            "2|x|0\n3|x|1\n",
        ),
        (
            "INSERT OR IGNORE INTO t VALUES(3,'x',0)",
            true,
            "1|x|1\n2|x|0\n3|x|0\n",
        ),
        (
            "INSERT INTO t VALUES(2,'y',1) ON CONFLICT(id) DO UPDATE SET active=1",
            false,
            "1|x|1\n2|x|0\n",
        ),
        (
            "INSERT INTO t VALUES(2,'y',0) ON CONFLICT(id) DO UPDATE SET code='x'",
            true,
            "1|x|1\n2|x|0\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER PRIMARY KEY,code,active);INSERT INTO t VALUES(1,'x',1),(2,'x',0);CREATE UNIQUE INDEX idx ON t(code) WHERE active=1;\"").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!("sqlite3 /db \"{operation};\""))
            .unwrap();
        assert_eq!(result.exit_code == 0, succeeds, "{operation}: {result:?}");
        let stored = shell
            .exec("sqlite3 /db 'SELECT id,code,active FROM t ORDER BY id;'")
            .unwrap();
        assert_eq!(stored.stdout, expected, "{operation}: {stored:?}");
    }
}
