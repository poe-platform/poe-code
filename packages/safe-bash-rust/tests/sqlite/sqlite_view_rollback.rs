use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_rolled_back_drop_view_survives_reopening() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "sqlite3 db 'CREATE TABLE orders(n); INSERT INTO orders VALUES(15); CREATE VIEW report AS SELECT n FROM orders;' || exit $?\nsqlite3 db 'BEGIN; DROP VIEW report; ROLLBACK;'\nprintf \"write=%s\\n\" \"$?\"\nsqlite3 db 'SELECT n FROM report;'",
            ExecOptions {
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "write=0\n15\n");

    let mut reader = Command::new("python3")
        .args(["-c", "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('SELECT n FROM report').fetchall()==[(15,)]\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    reader
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        )
        .unwrap();
    let output = reader.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn sqlite_view_snapshots_restore_dropped_created_and_renamed_views() {
    for (begin, end) in [
        ("BEGIN;", "ROLLBACK;"),
        ("SAVEPOINT outer;", "ROLLBACK;"),
        (
            "BEGIN; SAVEPOINT keep;",
            "ROLLBACK TO keep; RELEASE keep; COMMIT;",
        ),
        (
            "SAVEPOINT keep;",
            "ROLLBACK TO SAVEPOINT keep; RELEASE keep;",
        ),
        ("BEGIN;", ""),
        ("SAVEPOINT outer; SAVEPOINT inner;", ""),
        ("BEGIN; SAVEPOINT keep;", "RELEASE keep;"),
    ] {
        for change in [
            "DROP VIEW report; CREATE VIEW added AS SELECT n FROM orders;",
            "DROP VIEW report; CREATE VIEW report AS SELECT n+100 AS n FROM orders;",
            "ALTER TABLE orders RENAME COLUMN n TO amount;",
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!(
                "sqlite3 /db 'CREATE TABLE orders(n); INSERT INTO orders VALUES(15); CREATE VIEW report AS SELECT n FROM orders;' && sqlite3 /db '{begin} {change} {end}' && sqlite3 /db \"SELECT n FROM report; SELECT name FROM sqlite_master WHERE type='view';\""
            )).unwrap();
            assert_eq!(
                result.exit_code, 0,
                "{begin} {change} {end}: {}",
                result.stderr
            );
            assert_eq!(result.stderr, "", "{begin} {change} {end}");
            assert_eq!(result.stdout, "15\nreport\n", "{begin} {change} {end}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn sqlite_committed_view_changes_survive_reopening() {
    for (begin, end) in [("BEGIN;", "COMMIT;"), ("SAVEPOINT keep;", "RELEASE keep;")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 /db 'CREATE TABLE orders(n); INSERT INTO orders VALUES(15); CREATE VIEW report AS SELECT n FROM orders;' && sqlite3 /db '{begin} DROP VIEW report; CREATE VIEW replacement AS SELECT n+1 AS n FROM orders; {end}' && sqlite3 /db \"SELECT n FROM replacement; SELECT name FROM sqlite_master WHERE type='view';\""
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "16\nreplacement\n");
        assert!(!result.used_typescript_bridge);
    }
}
