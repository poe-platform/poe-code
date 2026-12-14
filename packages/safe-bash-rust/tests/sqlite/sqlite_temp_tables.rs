use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn dropping_temp_table_preserves_permanent_table_and_database_bytes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(19);' || exit $?\nsqlite3 /db 'CREATE TEMP TABLE t(n); INSERT INTO t VALUES(42); DROP TABLE t;'\nprintf \"write=%s\\n\" \"$?\"\nsqlite3 /db 'SELECT n FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "write=0\n19\n");
    assert!(!result.used_typescript_bridge);

    let mut reader = Command::new("python3")
        .args(["-c", "import sqlite3, sys\ndb = sqlite3.connect(':memory:')\ndb.deserialize(sys.stdin.buffer.read())\nassert db.execute('SELECT n FROM main.t').fetchall() == [(19,)]\nassert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]"])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().unwrap();
    reader
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        )
        .unwrap();
    let checked = reader.wait_with_output().unwrap();
    assert!(
        checked.status.success(),
        "{}",
        String::from_utf8_lossy(&checked.stderr)
    );
}

#[test]
fn temporary_tables_shadow_main_only_until_dropped_or_connection_closes() {
    for create in [
        "CREATE TEMP TABLE t(n)",
        "CREATE TEMPORARY TABLE T(n)",
        "CREATE TABLE temp.t(n)",
        "CREATE TEMP TABLE t AS SELECT n FROM main.t WHERE n=0",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db <<'SQL'\nCREATE TABLE t(n); INSERT INTO t VALUES(19); {create}; INSERT INTO t VALUES(42); SELECT n FROM t; SELECT n FROM main.t; SELECT n FROM temp.t; UPDATE main.t SET n=20; SELECT n FROM main.t; DELETE FROM main.t; INSERT INTO main.t VALUES(19); UPDATE t SET n=43; SELECT n FROM temp.t; DELETE FROM t; INSERT INTO temp.t VALUES(44); SELECT n FROM t;\nSQL\nsqlite3 /db 'SELECT n FROM t; SELECT name FROM sqlite_master;'" )).unwrap();
        assert_eq!(result.exit_code, 0, "{create}: {result:?}");
        assert_eq!(result.stderr, "", "{create}");
        assert_eq!(result.stdout, "42\n19\n42\n20\n43\n44\n19\nt\n", "{create}");
    }
}

#[test]
fn temp_drop_leaves_main_indexes_triggers_and_foreign_keys_intact() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db <<'SQL'\nPRAGMA foreign_keys=ON; CREATE TABLE t(n INTEGER PRIMARY KEY); CREATE INDEX by_n ON t(n); CREATE TABLE child(n REFERENCES t(n) ON DELETE CASCADE); CREATE TABLE audit(n); CREATE TRIGGER removed AFTER DELETE ON t BEGIN INSERT INTO audit VALUES(OLD.n); END; INSERT INTO t VALUES(19); INSERT INTO child VALUES(19); CREATE TEMP TABLE t(n); INSERT INTO t VALUES(42); DROP TABLE t; SELECT n FROM t; SELECT n FROM child; SELECT count(*) FROM audit;\nSQL\nsqlite3 /db <<'SQL'\nSELECT name FROM sqlite_master WHERE type='index'; DELETE FROM t; SELECT n FROM audit;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "19\n19\n0\nby_n\n19\n");
}

#[test]
fn main_and_temp_ddl_are_independent_and_transactional() {
    for transaction in [
        "BEGIN; DROP TABLE t; ROLLBACK;",
        "SAVEPOINT s; DROP TABLE temp.t; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db <<'SQL'\nPRAGMA foreign_keys=ON; CREATE TEMP TABLE t(n); INSERT INTO t VALUES(42); CREATE TABLE t(n); INSERT INTO main.t VALUES(19); CREATE TEMP TABLE IF NOT EXISTS t(n); {transaction} SELECT n FROM t; DROP TABLE main.t; SELECT n FROM t; CREATE TABLE main.t(n); INSERT INTO main.t VALUES(20); DROP TABLE IF EXISTS temp.t; SELECT n FROM t;\nSQL\nsqlite3 /db 'SELECT n FROM main.t;'" )).unwrap();
        assert_eq!(result.exit_code, 0, "{transaction}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "42\n42\n20\n20\n");
    }
}

#[test]
fn backup_and_main_catalog_exclude_live_temp_tables() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(n); INSERT INTO t VALUES(19); CREATE TEMP TABLE t(n); INSERT INTO t VALUES(42); CREATE TEMP TABLE staging(n); SELECT name FROM sqlite_master ORDER BY name;\n.backup /backup\nSQL\nsqlite3 /backup 'SELECT n FROM t; SELECT name FROM sqlite_master ORDER BY name;'\nsqlite3 /db 'SELECT n FROM t; SELECT name FROM sqlite_master ORDER BY name;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "t\n19\nt\n19\nt\n");
}

#[test]
fn renaming_temp_table_keeps_it_out_of_the_permanent_schema() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(n); INSERT INTO t VALUES(19); CREATE TABLE staging(n); INSERT INTO staging VALUES(7); CREATE TEMP TABLE t(n); INSERT INTO t VALUES(42); ALTER TABLE t RENAME TO staging; SELECT n FROM staging; SELECT n FROM t;\nSQL\nsqlite3 /db 'SELECT n FROM t; SELECT n FROM staging;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "42\n19\n19\n7\n");
}
