use safe_bash_rust::Shell;

#[test]
fn sqlite_nullable_checks_preserve_inserted_and_updated_rows() {
    for check in ["q>0", "q>0 AND id>0", "q>0 OR id<0", "NOT (q<=0)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY, q INT CHECK({check}));'"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{check}: {setup:?}");
        for (operation, expected) in [
            ("INSERT INTO t VALUES(1,NULL)", "1|NULL\n"),
            ("UPDATE t SET q=2", "1|2\n"),
            ("UPDATE t SET q=NULL", "1|NULL\n"),
        ] {
            let result = shell.exec(&format!("sqlite3 /db '{operation}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{check}: {operation}: {result:?}");
            assert_eq!(result.stderr, "");
            let stored = shell
                .exec("sqlite3 /db 'SELECT id,quote(q) FROM t'")
                .unwrap();
            assert_eq!(stored.exit_code, 0, "{stored:?}");
            assert_eq!(stored.stdout, expected, "{check}: {operation}");
        }
        let filtered = shell
            .exec(&format!(
                "sqlite3 /db 'SELECT count(*) FROM t WHERE {check}'"
            ))
            .unwrap();
        assert_eq!(filtered.exit_code, 0, "{filtered:?}");
        assert_eq!(filtered.stdout, "0\n", "{check}");
        for operation in ["INSERT INTO t VALUES(2,0)", "UPDATE t SET q=-1"] {
            let result = shell.exec(&format!("sqlite3 /db '{operation}'")).unwrap();
            assert_eq!(result.exit_code, 1, "{check}: {operation}: {result:?}");
            assert!(
                result.stderr.contains("CHECK constraint failed"),
                "{result:?}"
            );
            let stored = shell
                .exec("sqlite3 /db 'SELECT id,quote(q) FROM t'")
                .unwrap();
            assert_eq!(stored.stdout, "1|NULL\n", "{check}: {operation}");
        }
    }
}

#[test]
fn sqlite_unknown_check_does_not_override_false_or_not_null() {
    for constraint in [
        "CHECK(q>0 AND 0)",
        "NOT NULL CHECK(q>0)",
        "CHECK(q>0), CHECK (0)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db 'CREATE TABLE t(q INT {constraint});'"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec("sqlite3 /db 'INSERT INTO t VALUES(NULL)'")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{constraint}: {result:?}");
        let stored = shell.exec("sqlite3 /db 'SELECT count(*) FROM t'").unwrap();
        assert_eq!(stored.stdout, "0\n", "{constraint}");
    }
}
