use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_trigger_fail_preserves_written_rows_after_reopening() {
    for (timing, expected) in [("AFTER", "1\n2\n2\n"), ("BEFORE", "1\n2\n")] {
        for insert in [
            "INSERT INTO t VALUES(1),(2),(3)",
            "INSERT INTO t SELECT k FROM source ORDER BY k",
            "WITH input(k) AS (VALUES (1),(2),(3)) INSERT INTO t SELECT k FROM input",
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = shell.exec(&format!("sqlite3 /db \"CREATE TABLE t(k INTEGER PRIMARY KEY); CREATE TABLE audit(k); CREATE TABLE source(k); INSERT INTO source VALUES(1),(2),(3); CREATE TRIGGER au {timing} INSERT ON t WHEN NEW.k=2 BEGIN INSERT INTO audit VALUES(NEW.k); SELECT RAISE(FAIL,'stop'); END;\"")).unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell
                .exec_with_options(
                    &format!("sqlite3 /db '{insert};'"),
                    ExecOptions {
                        cwd: Some("/".into()),
                        env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            let stored = shell
                .exec("sqlite3 /db 'SELECT k FROM t ORDER BY k; SELECT k FROM audit;'")
                .unwrap();
            assert_eq!(stored.exit_code, 0, "{stored:?}");
            assert_eq!(stored.stdout, expected, "{timing}: {insert}: {result:?}");
            assert_eq!(result.exit_code, 19, "{result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "Error: stepping, stop (19)\n");
        }
    }
}

#[test]
fn sqlite_trigger_abort_rolls_back_statement_and_audit() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(k INTEGER PRIMARY KEY); INSERT INTO t VALUES(9); CREATE TABLE audit(k); CREATE TRIGGER au AFTER INSERT ON t WHEN NEW.k=2 BEGIN INSERT INTO audit VALUES(NEW.k); SELECT RAISE(ABORT,'stop'); END;\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let failed = shell
        .exec("sqlite3 /db 'INSERT INTO t VALUES(1),(2),(3);'")
        .unwrap();
    assert_ne!(failed.exit_code, 0, "{failed:?}");
    let stored = shell
        .exec("sqlite3 /db 'SELECT k FROM t ORDER BY k; SELECT count(*) FROM audit;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "9\n0\n");
}

#[test]
fn sqlite_trigger_fail_survives_nested_insert_and_update_statements() {
    for (outer, expected) in [
        ("INSERT INTO parent VALUES(1),(2),(3)", "0\n1\n"),
        ("UPDATE parent SET k=1 WHERE k=0", "1\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let op = if outer.starts_with("INSERT") {
            "INSERT"
        } else {
            "UPDATE"
        };
        let setup = shell.exec(&format!("sqlite3 /db \"CREATE TABLE parent(k); INSERT INTO parent VALUES(0); CREATE TABLE t(k INTEGER PRIMARY KEY); CREATE TABLE audit(k); CREATE TRIGGER au AFTER INSERT ON t WHEN NEW.k=2 BEGIN INSERT INTO audit VALUES(NEW.k); SELECT CASE WHEN NEW.k=2 THEN RAISE(FAIL,'stop') END; END; CREATE TRIGGER nested AFTER {op} ON parent BEGIN INSERT INTO t VALUES(NEW.k),(2),(3); END;\"")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let failed = shell.exec(&format!("sqlite3 /db '{outer};'")).unwrap();
        let stored = shell
            .exec("sqlite3 /db 'SELECT k FROM t ORDER BY k; SELECT k FROM audit;'")
            .unwrap();
        assert_eq!(stored.stdout, "1\n2\n2\n", "{outer}: {failed:?}");
        let parent = shell
            .exec("sqlite3 /db 'SELECT k FROM parent ORDER BY k;'")
            .unwrap();
        // The nested failure interrupts the outer statement on its first row.
        assert_eq!(parent.stdout, expected, "{outer}");
        assert_eq!(failed.exit_code, 19, "{failed:?}");
        assert_eq!(failed.stderr, "Error: stepping, stop (19)\n");
    }
}

#[test]
fn sqlite_trigger_fail_stops_update_and_delete_at_the_triggering_row() {
    for (op, statement, timing, expected) in [
        ("UPDATE", "UPDATE t SET v=1", "AFTER", "1|1\n2|1\n3|0\n2\n"),
        ("UPDATE", "UPDATE t SET v=1", "BEFORE", "1|1\n2|0\n3|0\n2\n"),
        (
            "UPDATE",
            "INSERT INTO t VALUES(1,1),(2,1),(3,1) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            "AFTER",
            "1|1\n2|1\n3|0\n2\n",
        ),
        (
            "DELETE",
            "PRAGMA recursive_triggers=ON; INSERT OR REPLACE INTO t VALUES(1,1),(2,1),(3,1)",
            "AFTER",
            "1|1\n3|0\n2\n",
        ),
        (
            "DELETE",
            "PRAGMA recursive_triggers=ON; INSERT OR REPLACE INTO t VALUES(1,1),(2,1),(3,1)",
            "BEFORE",
            "1|1\n2|0\n3|0\n2\n",
        ),
        ("DELETE", "DELETE FROM t", "AFTER", "3|0\n2\n"),
        ("DELETE", "DELETE FROM t", "BEFORE", "2|0\n3|0\n2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!("sqlite3 /db \"CREATE TABLE t(k INTEGER PRIMARY KEY,v); INSERT INTO t VALUES(1,0),(2,0),(3,0); CREATE TABLE audit(k); CREATE TRIGGER au {timing} {op} ON t WHEN OLD.k=2 BEGIN INSERT INTO audit VALUES(OLD.k); SELECT RAISE(FAIL,'stop'); END;\"")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let failed = shell.exec(&format!("sqlite3 /db '{statement};'")).unwrap();
        let stored = shell
            .exec("sqlite3 /db 'SELECT k,v FROM t ORDER BY k; SELECT k FROM audit;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, expected, "{op} {timing}: {failed:?}");
        assert_eq!(failed.exit_code, 19, "{failed:?}");
    }
}

#[test]
fn sqlite_trigger_fail_does_not_commit_an_open_transaction() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db \"CREATE TABLE t(k INTEGER PRIMARY KEY); INSERT INTO t VALUES(9); CREATE TABLE audit(k); CREATE TRIGGER au AFTER INSERT ON t WHEN NEW.k=2 BEGIN INSERT INTO audit VALUES(NEW.k); SELECT RAISE(FAIL,'stop'); END;\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let failed = shell
        .exec("sqlite3 /db 'BEGIN; INSERT INTO t VALUES(1),(2),(3); COMMIT;'")
        .unwrap();
    assert_eq!(failed.exit_code, 19, "{failed:?}");
    let stored = shell
        .exec("sqlite3 /db 'SELECT k FROM t ORDER BY k; SELECT count(*) FROM audit;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "9\n0\n");
}
