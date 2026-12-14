use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_replace_runs_parent_delete_actions_and_persists_them() {
    for (action, enabled, succeeds, child) in [
        ("CASCADE", true, true, ""),
        ("CASCADE", false, true, "1\n"),
        ("SET NULL", true, true, "NULL\n"),
        ("SET DEFAULT", true, true, "2\n"),
        ("RESTRICT", true, false, "1\n"),
        ("NO ACTION", true, true, "1\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec(&format!("sqlite3 db 'CREATE TABLE p(id INTEGER PRIMARY KEY,v); CREATE TABLE c(pid INT DEFAULT 2 REFERENCES p(id) ON DELETE {action}); INSERT INTO p VALUES(1,4),(2,8); INSERT INTO c VALUES(1);'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let operation = shell
            .exec(&format!(
                "sqlite3 db 'PRAGMA foreign_keys={}; INSERT OR REPLACE INTO p VALUES(1,6);'",
                if enabled { "ON" } else { "OFF" }
            ))
            .unwrap();
        assert_eq!(
            operation.exit_code,
            i32::from(!succeeds),
            "{action}: {operation:?}"
        );
        let stored = shell.exec("sqlite3 db 'SELECT * FROM p ORDER BY id; SELECT coalesce(pid, char(78,85,76,76)) FROM c;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(
            stored.stdout,
            format!("1|{}\n2|8\n{child}", if succeeds { 6 } else { 4 }),
            "{action}, enabled={enabled}"
        );
    }
}

#[test]
fn sqlite_replace_cascades_all_conflicts_and_rolls_back_failed_statements() {
    for (schema, operation, succeeds, expected) in [
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY,v UNIQUE); CREATE TABLE c(pid REFERENCES p(id) ON DELETE CASCADE); CREATE TABLE g(pid REFERENCES c(pid) ON DELETE CASCADE); INSERT INTO p VALUES(1,4),(2,6); INSERT INTO c VALUES(1),(2); INSERT INTO g VALUES(1),(2);",
            "INSERT OR REPLACE INTO p VALUES(1,6);",
            true,
            "1|6\n0\n0\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY,v UNIQUE); CREATE TABLE c(pid REFERENCES p(id) ON DELETE CASCADE); CREATE TABLE g(pid REFERENCES c(pid) ON DELETE RESTRICT); INSERT INTO p VALUES(1,4); INSERT INTO c VALUES(1); INSERT INTO g VALUES(1);",
            "INSERT OR REPLACE INTO p VALUES(1,6);",
            false,
            "1|4\n1\n1\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY,v UNIQUE); CREATE TABLE c(pid REFERENCES p(id)); CREATE TABLE g(pid); INSERT INTO p VALUES(1,4); INSERT INTO c VALUES(1);",
            "INSERT OR REPLACE INTO p VALUES(2,4);",
            false,
            "1|4\n1\n0\n",
        ),
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY,v UNIQUE); CREATE TABLE c(pid REFERENCES p(id) ON DELETE CASCADE); CREATE TABLE g(pid); INSERT INTO p VALUES(1,4); INSERT INTO c VALUES(1);",
            "BEGIN; INSERT OR REPLACE INTO p VALUES(1,6); ROLLBACK;",
            true,
            "1|4\n1\n0\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!("sqlite3 db '{schema}'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!("sqlite3 db 'PRAGMA foreign_keys=ON; {operation}'"))
            .unwrap();
        assert_eq!(
            result.exit_code,
            i32::from(!succeeds),
            "{operation}: {result:?}"
        );
        let stored = shell.exec("sqlite3 db 'SELECT * FROM p ORDER BY id; SELECT count(*) FROM c; SELECT count(*) FROM g;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, expected, "{schema}: {operation}");
    }
}
