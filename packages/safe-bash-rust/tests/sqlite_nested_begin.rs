use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_nested_begin_stops_before_commit_and_preserves_database() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 db 'CREATE TABLE t(n); INSERT INTO t VALUES(4);' || exit $?\nsqlite3 db 'BEGIN; DELETE FROM t; BEGIN; COMMIT;'\nprintf \"write=%s\\n\" \"$?\"\nsqlite3 db 'SELECT n FROM t;'",
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "write=1\n4\n");
    assert_eq!(
        result.stderr,
        "Error: stepping, cannot start a transaction within a transaction\n"
    );
    assert!(!result.used_typescript_bridge);

    let mut reader = Command::new("python3")
        .args(["-c", "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('SELECT n FROM t').fetchall()==[(4,)]\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]"])
        .stdin(Stdio::piped())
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
fn sqlite_nested_begin_rejects_all_transaction_modes_and_savepoint_transactions() {
    for opening in ["BEGIN", "SAVEPOINT outer"] {
        for nested in [
            "BEGIN",
            "BEGIN DEFERRED",
            "BEGIN IMMEDIATE",
            "BEGIN EXCLUSIVE TRANSACTION",
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!(
                "sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(4);'\nsqlite3 /db '{opening}; DELETE FROM t; {nested}; COMMIT;'\nprintf 'write=%s\\n' \"$?\"\nsqlite3 /db 'SELECT n FROM t;'"
            )).unwrap();
            assert_eq!(result.exit_code, 0);
            assert_eq!(result.stdout, "write=1\n4\n", "{opening}; {nested}");
            assert_eq!(
                result.stderr,
                "Error: stepping, cannot start a transaction within a transaction\n"
            );
        }
    }
}

#[test]
fn sqlite_nested_begin_obeys_stdin_bail_and_retains_original_snapshot() {
    for opening in ["BEGIN", "SAVEPOINT outer"] {
        for (option, ending, expected) in [
            ("-bail", "COMMIT", "4\n"),
            ("", "ROLLBACK", "4\n"),
            ("", "COMMIT", ""),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let setup = shell
                .exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(4);'")
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
            let result = shell
                .exec_with_options(
                    &format!("sqlite3 {option} /db"),
                    ExecOptions {
                        stdin: Some(format!("{opening};\nDELETE FROM t;\nBEGIN;\n{ending};\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 1, "{option} {opening}; {ending}");
            assert_eq!(
                result.stderr,
                "Error: stepping, cannot start a transaction within a transaction\n"
            );
            let reopened = shell.exec("sqlite3 /db 'SELECT n FROM t;'").unwrap();
            assert_eq!(reopened.exit_code, 0, "{}", reopened.stderr);
            assert_eq!(reopened.stdout, expected, "{option} {opening}; {ending}");
        }
    }
}

#[test]
fn sqlite_begin_after_finishing_a_transaction_succeeds() {
    for previous in [
        "BEGIN; COMMIT",
        "BEGIN; ROLLBACK",
        "SAVEPOINT outer; RELEASE outer",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 /db 'CREATE TABLE t(n); {previous}; BEGIN IMMEDIATE; INSERT INTO t VALUES(4); COMMIT;' && sqlite3 /db 'SELECT n FROM t;'"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "4\n");
        assert_eq!(result.stderr, "");
    }
}
