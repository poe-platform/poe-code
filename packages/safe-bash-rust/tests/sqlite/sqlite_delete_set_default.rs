use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_delete_set_default_checks_persisted_references() {
    for (name, schema, parents, children, operation, expected, succeeds) in [
        (
            "missing parent",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "DELETE FROM p WHERE id=1;",
            "1\n1\n",
            false,
        ),
        (
            "deleted default parent",
            "x INT DEFAULT 1 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "DELETE FROM p WHERE id=1;",
            "1\n1\n",
            false,
        ),
        (
            "multiple parents deleted",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1),(9)",
            "(1)",
            "DELETE FROM p;",
            "1\n9\n1\n",
            false,
        ),
        (
            "valid default",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1),(9)",
            "(1)",
            "DELETE FROM p WHERE id=1;",
            "9\n9\n",
            true,
        ),
        (
            "implicit null default",
            "x INT REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "DELETE FROM p WHERE id=1;",
            "\n",
            true,
        ),
        (
            "explicit null default",
            "x INT DEFAULT NULL REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "DELETE FROM p WHERE id=1;",
            "\n",
            true,
        ),
        (
            "unrelated orphan",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1),(9)",
            "(1),(8)",
            "DELETE FROM p WHERE id=1;",
            "9\n8\n9\n",
            true,
        ),
        (
            "disabled constraints",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "PRAGMA foreign_keys=OFF; DELETE FROM p WHERE id=1;",
            "1\n",
            true,
        ),
        (
            "deferred repaired",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT DEFERRABLE INITIALLY DEFERRED",
            "(1)",
            "(1)",
            "BEGIN; DELETE FROM p WHERE id=1; INSERT INTO p VALUES(9); COMMIT;",
            "9\n9\n",
            true,
        ),
        (
            "pragma deferred repaired",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "PRAGMA defer_foreign_keys=ON; BEGIN; DELETE FROM p WHERE id=1; INSERT INTO p VALUES(9); COMMIT;",
            "9\n9\n",
            true,
        ),
        (
            "deferred autocommit",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT DEFERRABLE INITIALLY DEFERRED",
            "(1)",
            "(1)",
            "DELETE FROM p WHERE id=1;",
            "1\n1\n",
            false,
        ),
        (
            "after trigger repairs",
            "x INT DEFAULT 9 REFERENCES p(id) ON DELETE SET DEFAULT",
            "(1)",
            "(1)",
            "CREATE TRIGGER repair AFTER DELETE ON p BEGIN INSERT INTO p VALUES(9); END; DELETE FROM p WHERE id=1;",
            "9\n9\n",
            true,
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell.exec(&format!("sqlite3 db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c({schema}); INSERT INTO p VALUES{parents}; INSERT INTO c VALUES{children};'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{name}: {setup:?}");
        let result = shell.exec(&format!("sqlite3 db 'PRAGMA foreign_keys=ON; {operation}'\nprintf \"operation=%s\\n\" \"$?\"\nsqlite3 db 'SELECT id FROM p ORDER BY id; SELECT x FROM c ORDER BY x;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{name}: {result:?}");
        assert!(!result.used_typescript_bridge, "{name}");
        assert_eq!(
            result.stdout,
            format!("operation={}\n{expected}", if succeeds { 0 } else { 19 }),
            "{name}: {result:?}"
        );
        assert_eq!(
            result.stderr,
            if succeeds {
                ""
            } else {
                "Error: stepping, FOREIGN KEY constraint failed (19)\n"
            },
            "{name}"
        );
    }
}

#[test]
fn sqlite_delete_set_default_rolls_back_composite_cascade_and_triggers() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell.exec("sqlite3 db 'CREATE TABLE root(id PRIMARY KEY); CREATE TABLE p(a REFERENCES root(id) ON DELETE CASCADE,b,PRIMARY KEY(a,b)); CREATE TABLE c(x DEFAULT 8,y DEFAULT 9,FOREIGN KEY(x,y) REFERENCES p(a,b) ON DELETE SET DEFAULT); CREATE TABLE audit(id); CREATE TRIGGER log_delete AFTER DELETE ON p BEGIN INSERT INTO audit VALUES(old.a); END; INSERT INTO root VALUES(1); INSERT INTO p VALUES(1,2); INSERT INTO c VALUES(1,2);'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell.exec("sqlite3 db 'PRAGMA foreign_keys=ON; DELETE FROM root RETURNING id;'\nprintf \"operation=%s\\n\" \"$?\"\nsqlite3 db 'SELECT id FROM root; SELECT a,b FROM p; SELECT x,y FROM c; SELECT count(*) FROM audit;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stdout, "operation=19\n1\n1|2\n1|2\n0\n");
    assert_eq!(
        result.stderr,
        "Error: stepping, FOREIGN KEY constraint failed (19)\n"
    );
}
