use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn duplicate_alter_columns_leave_a_readable_database() {
    for alteration in [
        "RENAME COLUMN old TO kept",
        "RENAME COLUMN OLD TO KePt",
        "RENAME COLUMN old TO \"kept\"",
        "ADD COLUMN kept INT",
        "ADD COLUMN KePt INT DEFAULT 7",
        "ADD \"kept\" TEXT",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,old INT,kept INT); INSERT INTO t VALUES(1,45,99); CREATE VIEW v AS SELECT old,kept FROM t;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db 'INSERT INTO t VALUES(2,46,100); ALTER TABLE t {alteration}; DELETE FROM t;'")).unwrap();
        assert_eq!(result.exit_code, 1, "{alteration}: {result:?}");
        assert!(
            result.stderr.contains("duplicate column name:"),
            "{result:?}"
        );
        let rows = shell
            .exec("sqlite3 /db 'SELECT * FROM t; SELECT * FROM v;'")
            .unwrap();
        assert_eq!(rows.exit_code, 0, "{rows:?}");
        assert_eq!(rows.stdout, "1|45|99\n2|46|100\n45|99\n46|100\n");

        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
assert db.execute('SELECT * FROM t').fetchall() == [(1,45,99),(2,46,100)]
assert db.execute('SELECT * FROM v').fetchall() == [(45,99),(46,100)]
"#,
            ])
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
        let checked = reader.wait_with_output().unwrap();
        assert!(
            checked.status.success(),
            "{alteration}: {}",
            String::from_utf8_lossy(&checked.stderr)
        );
    }
}

#[test]
fn renaming_a_column_to_itself_or_changing_its_case_is_valid() {
    for name in ["old", "OLD"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE t(old INT,kept INT); INSERT INTO t VALUES(45,99); ALTER TABLE t RENAME COLUMN old TO {name}; SELECT * FROM t;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "45|99\n");
    }
}
