use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_rolled_back_migration_restores_persisted_user_version() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "sqlite3 db 'PRAGMA user_version=3; CREATE TABLE a(x);' || exit $?\nsqlite3 db 'BEGIN; PRAGMA user_version=4; ALTER TABLE a ADD COLUMN new_field INT; ROLLBACK;'\nprintf \"write=%s\\n\" \"$?\"\nsqlite3 db 'PRAGMA user_version; PRAGMA table_info(a);'",
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "write=0\n3\n0|x||0||0\n");
    assert!(!result.used_typescript_bridge);

    let mut reader = Command::new("python3")
        .args(["-c", "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('PRAGMA user_version').fetchall()==[(3,)]\nassert c.execute('PRAGMA table_info(a)').fetchall()==[(0,'x','',0,None,0)]\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]"])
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
fn sqlite_header_values_follow_transaction_and_savepoint_outcomes() {
    for (begin, end, committed) in [
        ("BEGIN;", "ROLLBACK;", false),
        ("BEGIN;", "", false),
        ("SAVEPOINT outer;", "ROLLBACK;", false),
        ("SAVEPOINT outer;", "", false),
        (
            "SAVEPOINT outer;",
            "ROLLBACK TO outer; RELEASE outer;",
            false,
        ),
        (
            "BEGIN; SAVEPOINT inner;",
            "ROLLBACK TO SAVEPOINT inner; RELEASE inner; COMMIT;",
            false,
        ),
        ("BEGIN; SAVEPOINT inner;", "RELEASE inner;", false),
        ("BEGIN;", "COMMIT;", true),
        ("BEGIN;", "END TRANSACTION;", true),
        ("SAVEPOINT outer;", "RELEASE outer;", true),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell
            .exec(
                "sqlite3 /db 'CREATE TABLE a(x); PRAGMA user_version=3; PRAGMA application_id=7;'",
            )
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let changed = shell
            .exec(&format!(
                "sqlite3 /db '{begin} PRAGMA user_version=4; PRAGMA application_id=8; {end}'"
            ))
            .unwrap();
        assert_eq!(changed.exit_code, 0, "{begin} {end}: {changed:?}");
        assert_eq!(changed.stderr, "");
        let reopened = shell
            .exec("sqlite3 /db 'PRAGMA user_version; PRAGMA application_id;'")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stderr, "");
        assert_eq!(
            reopened.stdout,
            if committed { "4\n8\n" } else { "3\n7\n" },
            "{begin} {end}"
        );
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap();
        assert_eq!(
            &bytes[60..64],
            &(if committed { 4i32 } else { 3 }).to_be_bytes(),
            "{begin} {end}"
        );
        assert_eq!(
            &bytes[68..72],
            &(if committed { 8i32 } else { 7 }).to_be_bytes(),
            "{begin} {end}"
        );
    }
}

#[test]
fn sqlite_header_nested_rollback_keeps_outer_changes_and_retains_savepoint() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE a(x); PRAGMA user_version=3; PRAGMA application_id=7; BEGIN; PRAGMA user_version=4; PRAGMA application_id=8; SAVEPOINT keep; PRAGMA user_version=5; PRAGMA application_id=9; SAVEPOINT nested; PRAGMA user_version=6; ROLLBACK TO keep; PRAGMA user_version; PRAGMA application_id; PRAGMA user_version=10; PRAGMA application_id=11; ROLLBACK TO keep; PRAGMA user_version; PRAGMA application_id; RELEASE keep; COMMIT;' && sqlite3 /db 'PRAGMA user_version; PRAGMA application_id;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "4\n8\n4\n8\n4\n8\n");
}

#[test]
fn sqlite_header_uncommitted_values_roll_back_after_statement_error() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("sqlite3 /db 'CREATE TABLE a(x UNIQUE); INSERT INTO a VALUES(1); PRAGMA user_version=3; PRAGMA application_id=7;'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let failed = shell.exec("sqlite3 /db 'BEGIN; PRAGMA user_version=4; PRAGMA application_id=8; INSERT INTO a VALUES(1); COMMIT;'").unwrap();
    assert_ne!(failed.exit_code, 0);
    assert!(failed.stderr.contains("UNIQUE constraint failed"));
    let reopened = shell
        .exec("sqlite3 /db 'PRAGMA user_version; PRAGMA application_id;'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stderr, "");
    assert_eq!(reopened.stdout, "3\n7\n");
}
