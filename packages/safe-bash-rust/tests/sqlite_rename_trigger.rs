use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_rename_column_preserves_persisted_audit_trigger() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,v INT); CREATE TABLE history(n); INSERT INTO t VALUES(1,3); CREATE TRIGGER ar AFTER UPDATE OF v ON t BEGIN INSERT INTO history VALUES(NEW.v); END;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE t RENAME COLUMN v TO n; UPDATE t SET n=9;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell
        .exec("sqlite3 /db 'SELECT n FROM history; UPDATE t SET n=12; SELECT n FROM history;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "9\n9\n12\n");
}

#[test]
fn sqlite_rename_column_preserves_trigger_conditions_and_unrelated_names() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(v,v2); CREATE TABLE other(v); CREATE TABLE history(v); INSERT INTO t VALUES(3,7); INSERT INTO other VALUES(1); CREATE TRIGGER ar AFTER UPDATE OF V,v2 ON t WHEN NEW.v>OLD.v BEGIN INSERT INTO history(v) VALUES(OLD.v || ':' || NEW.V || ':' || NEW.v2 || ':NEW.v'); END; CREATE TRIGGER other_ar AFTER UPDATE OF v ON other BEGIN INSERT INTO history(v) VALUES(NEW.v); END;\nSQL").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE T RENAME COLUMN V TO n; UPDATE t SET n=9;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell.exec("sqlite3 /db 'UPDATE t SET n=8; UPDATE t SET n=10; UPDATE other SET v=42; SELECT v FROM history;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "3:9:7:NEW.v\n8:10:7:NEW.v\n42\n");
}

#[test]
fn sqlite_rename_column_trigger_changes_roll_back() {
    for transaction in [
        "BEGIN; ALTER TABLE t RENAME COLUMN v TO n; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE t RENAME COLUMN v TO n; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(v); CREATE TABLE history(n); INSERT INTO t VALUES(3); CREATE TRIGGER ar AFTER UPDATE OF v ON t BEGIN INSERT INTO history VALUES(NEW.v); END;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let rolled_back = shell.exec(&format!("sqlite3 /db '{transaction}'")).unwrap();
        assert_eq!(rolled_back.exit_code, 0, "{rolled_back:?}");
        let stored = shell
            .exec("sqlite3 /db 'UPDATE t SET v=9; SELECT n FROM history;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "9\n");
    }
}

#[test]
fn sqlite_rename_column_updates_trigger_on_another_table() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(amount INT); CREATE TABLE history(amount INT); CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.amount; INSERT INTO history(amount) VALUES(NEW.amount); END;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE invoice RENAME COLUMN amount TO gross;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell.exec("sqlite3 /db 'INSERT INTO booking VALUES(5); SELECT gross FROM invoice; SELECT amount FROM history;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "45\n5\n");
}

#[test]
fn sqlite_renamed_cross_table_triggers_match_independent_sqlite() {
    use safe_bash_rust::{MemoryVfs, ShellOptions};
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::sync::Arc;

    fn python(script: &str, input: &[u8]) -> Vec<u8> {
        let mut child = Command::new("python3")
            .args(["-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(input).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    }

    for (trigger, action, query) in [
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.amount; INSERT INTO history(amount) VALUES(NEW.amount); END;",
            "INSERT INTO booking VALUES(5);",
            "SELECT gross FROM invoice",
        ),
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN INSERT INTO invoice(amount) VALUES(NEW.amount); END;",
            "INSERT INTO booking VALUES(5);",
            "SELECT gross FROM invoice ORDER BY gross",
        ),
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN DELETE FROM invoice WHERE amount=NEW.amount; END;",
            "INSERT INTO booking VALUES(40);",
            "SELECT count(*) FROM invoice",
        ),
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN INSERT INTO history(amount) SELECT i.amount+NEW.amount FROM invoice AS i; END;",
            "INSERT INTO booking VALUES(5);",
            "SELECT amount FROM history",
        ),
        (
            "CREATE TRIGGER post AFTER INSERT ON booking WHEN (SELECT amount FROM invoice)>NEW.amount BEGIN INSERT INTO history(amount) VALUES(NEW.amount); END;",
            "INSERT INTO booking VALUES(5);",
            "SELECT amount FROM history",
        ),
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+(SELECT amount FROM booking LIMIT 1); END;",
            "INSERT INTO booking VALUES(5);",
            "SELECT gross FROM invoice",
        ),
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET `amount`=[amount]+NEW.amount /* amount stays in comments */; INSERT INTO history(amount) VALUES('amount'); END;",
            "INSERT INTO booking VALUES(5);",
            "SELECT gross,(SELECT amount FROM history) FROM invoice",
        ),
    ] {
        let setup = format!(
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(amount INT); CREATE TABLE history(amount); {trigger}"
        );
        let pristine = python(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            setup.as_bytes(),
        );
        let readback = format!(
            "assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nc.executescript({action:?})\nprint(c.execute({query:?}).fetchall())"
        );
        let migration = "ALTER TABLE invoice RENAME COLUMN amount TO gross;";
        let expected = python(
            &format!(
                "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nc.executescript({migration:?})\n{readback}"
            ),
            &pristine,
        );
        for imported in [true, false] {
            let fs = Arc::new(MemoryVfs::new());
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
            if imported {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &pristine,
                    &Default::default(),
                ))
                .unwrap();
            } else {
                let result = shell
                    .exec(&format!("sqlite3 /ledger.db <<'SQL'\n{setup}\nSQL"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let result = shell
                .exec(&format!("sqlite3 /ledger.db '{migration}'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            // Reopening and writing must retain the rewritten trigger definition.
            let result = shell
                .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(n);'")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                python(
                    &format!(
                        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\n{readback}"
                    ),
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default()
                    ))
                    .unwrap()
                ),
                expected,
                "{trigger}, imported={imported}"
            );
        }
    }
}
