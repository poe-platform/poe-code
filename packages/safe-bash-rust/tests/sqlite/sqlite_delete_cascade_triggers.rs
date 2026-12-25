use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

#[test]
fn sqlite_cascade_descendant_order_and_counters_match_recorded_sqlite() {
    // Recorded with SQLite 3.51.0; reference tools are not needed at test time.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("sqlite_delete_cascade_order.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let result = shell()
            .exec_with_options(
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(case["sql"].as_str().unwrap().into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {result:?}", case["name"]);
        assert_eq!(result.stderr, "", "{}", case["name"]);
        assert_eq!(
            result.stdout,
            case["stdout"].as_str().unwrap(),
            "{}",
            case["name"]
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_cascade_descendant_failure_rolls_back_all_levels() {
    let mut shell = shell();
    let setup = shell.exec("sqlite3 ledger.db \"CREATE TABLE p(id PRIMARY KEY); CREATE TABLE c(id PRIMARY KEY,pid REFERENCES p ON DELETE CASCADE); CREATE TABLE l(id PRIMARY KEY,cid REFERENCES c ON DELETE CASCADE); CREATE TABLE log(n UNIQUE); CREATE TRIGGER ct AFTER DELETE ON c BEGIN INSERT INTO log VALUES(OLD.id); END; CREATE TRIGGER lt AFTER DELETE ON l BEGIN INSERT INTO log VALUES(OLD.id); END; INSERT INTO p VALUES(1); INSERT INTO c VALUES(1,1); INSERT INTO l VALUES(1,1);\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    // The leaf writes first; its parent then fails on the same audit key.
    let failed = shell
        .exec_with_options(
            "sqlite3 ledger.db",
            ExecOptions {
                stdin: Some("PRAGMA foreign_keys=ON;\nDELETE FROM p RETURNING id;\nSELECT changes(),total_changes();\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(failed.exit_code, 0, "{failed:?}");
    assert!(
        failed.stderr.contains("UNIQUE constraint failed"),
        "{failed:?}"
    );
    // SQLite 3.51.0 retains the completed leaf delete and audit insert in
    // total_changes(), even though the statement's rows are rolled back.
    assert_eq!(failed.stdout, "0|2\n");
    assert!(!failed.used_typescript_bridge);
    let stored = shell.exec("sqlite3 ledger.db 'SELECT (SELECT count(*) FROM p),(SELECT count(*) FROM c),(SELECT count(*) FROM l),(SELECT count(*) FROM log);'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "1|1|1|0\n");
}

#[test]
fn sqlite_cascade_descendants_use_an_iterative_stack() {
    let rows = (1..=128)
        .map(|id| format!("({id},{})", if id == 1 { 1 } else { id - 1 }))
        .collect::<Vec<_>>()
        .join(",");
    let result = shell().exec(&format!("sqlite3 :memory: 'CREATE TABLE t(id PRIMARY KEY,pid REFERENCES t ON DELETE CASCADE); CREATE TABLE log(id); CREATE TRIGGER dt AFTER DELETE ON t BEGIN INSERT INTO log VALUES(old.id); END; INSERT INTO t VALUES{rows}; PRAGMA foreign_keys=ON; DELETE FROM t WHERE id=1; SELECT id FROM log; SELECT changes(),total_changes(); SELECT count(*) FROM t;'")).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let mut expected = (1..=128)
        .rev()
        .map(|id| format!("{id}\n"))
        .collect::<String>();
    expected.push_str("1|384\n0\n");
    assert_eq!(result.stdout, expected);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn sqlite_cascade_audit_trigger_survives_reopening() {
    let mut shell = shell();
    for (sql, expected) in [
        (
            "CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(x INT REFERENCES p ON DELETE CASCADE); CREATE TABLE log(n); CREATE TRIGGER ac AFTER DELETE ON c BEGIN INSERT INTO log VALUES(OLD.x); END; INSERT INTO p VALUES(2); INSERT INTO c VALUES(2);",
            "",
        ),
        ("PRAGMA foreign_keys=ON; DELETE FROM p;", ""),
        (
            "SELECT n FROM log; SELECT count(*) FROM p; SELECT count(*) FROM c;",
            "2\n0\n0\n",
        ),
        (
            "INSERT INTO p VALUES(3); INSERT INTO c VALUES(3); PRAGMA foreign_keys=ON; DELETE FROM p;",
            "",
        ),
        ("SELECT n FROM log ORDER BY n;", "2\n3\n"),
        (
            "SELECT sql FROM sqlite_master ORDER BY name;",
            "CREATE TRIGGER ac AFTER DELETE ON c BEGIN INSERT INTO log VALUES(OLD.x); END\nCREATE TABLE c(x INT REFERENCES p ON DELETE CASCADE)\nCREATE TABLE log(n)\nCREATE TABLE p(id INTEGER PRIMARY KEY)\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                "sqlite3 ledger.db",
                ExecOptions {
                    stdin: Some(sql.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{sql}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_cascade_audits_each_deleted_child_and_preserves_other_rows() {
    let mut shell = shell();
    let result = shell.exec("sqlite3 ledger.db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(x INT REFERENCES p ON DELETE CASCADE); CREATE TABLE log(n); CREATE TRIGGER ac AFTER DELETE ON c BEGIN INSERT INTO log VALUES(OLD.x); END; INSERT INTO p VALUES(1),(2),(3); INSERT INTO c VALUES(1),(2),(2),(3),(NULL); PRAGMA foreign_keys=ON; DELETE FROM p WHERE id=2;'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let result = shell.exec("sqlite3 ledger.db 'SELECT n FROM log; SELECT rowid,x FROM c ORDER BY rowid; SELECT id FROM p ORDER BY id; PRAGMA foreign_keys=OFF; DELETE FROM p; SELECT count(*) FROM log; SELECT count(*) FROM c;'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "2\n2\n1|1\n4|3\n5|\n1\n3\n2\n3\n", "")
    );
}

#[test]
fn sqlite_cascade_audit_failure_rolls_back_parent_children_and_prior_audit_rows() {
    let mut shell = shell();
    let result = shell.exec("sqlite3 ledger.db 'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(x INT REFERENCES p ON DELETE CASCADE); CREATE TABLE log(n UNIQUE); CREATE TRIGGER ac AFTER DELETE ON c BEGIN INSERT INTO log VALUES(OLD.x); END; INSERT INTO p VALUES(1),(2); INSERT INTO c VALUES(1),(2),(2);'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let result = shell
        .exec("sqlite3 ledger.db 'PRAGMA foreign_keys=ON; DELETE FROM p RETURNING id;'")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.is_empty(), "{result:?}");
    assert!(
        result.stderr.contains("UNIQUE constraint failed"),
        "{result:?}"
    );
    let result = shell.exec("sqlite3 ledger.db 'SELECT id FROM p ORDER BY id; SELECT rowid,x FROM c ORDER BY rowid; SELECT count(*) FROM log;'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\n2\n1|1\n2|2\n3|2\n0\n", "")
    );
}
