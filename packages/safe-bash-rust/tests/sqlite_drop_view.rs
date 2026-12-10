use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn drop_view_rejects_tables_and_preserves_stored_rows() {
    for sql in [
        "DROP VIEW t",
        "DROP VIEW IF EXISTS t",
        "DROP VIEW T",
        "DROP VIEW IF EXISTS \"T\"",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell
            .exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(34);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db '{sql};'")).unwrap();
        let reopened = shell.exec("sqlite3 /db 'SELECT n FROM t;'").unwrap();
        assert_eq!(reopened.stdout, "34\n", "{sql}: {result:?}; {reopened:?}");
        assert_eq!(result.exit_code, 1, "{sql}: {result:?}");
        assert!(
            result.stderr.contains("use DROP TABLE to delete table t"),
            "{result:?}"
        );
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        let mut reader = Command::new("python3")
            .args(["-c", "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.deserialize(sys.stdin.buffer.read()); assert db.execute('SELECT n FROM t').fetchall() == [(34,)]"])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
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
}

#[test]
fn drop_view_resolves_view_names_and_honors_if_exists() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(34); CREATE VIEW \"My View\" AS SELECT n FROM t;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let dropped = shell.exec("sqlite3 /db 'DROP VIEW \"MY VIEW\";'").unwrap();
    assert_eq!(dropped.exit_code, 0, "{dropped:?}");
    let schema = shell.exec("sqlite3 /db 'SELECT count(*) FROM sqlite_master WHERE type=\"view\"; SELECT n FROM t;'").unwrap();
    assert_eq!(schema.stdout, "0\n34\n", "{schema:?}");
    let missing = shell.exec("sqlite3 /db 'DROP VIEW missing;'").unwrap();
    assert_eq!(missing.exit_code, 1, "{missing:?}");
    assert!(
        missing.stderr.contains("no such view: missing"),
        "{missing:?}"
    );
    let ignored = shell
        .exec("sqlite3 /db 'DROP VIEW IF EXISTS missing;'")
        .unwrap();
    assert_eq!(ignored.exit_code, 0, "{ignored:?}");
    assert_eq!(ignored.stderr, "");
}
