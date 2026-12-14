use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_delete_deduplicates_by_rowid_and_preserves_persisted_invoices() {
    let fixture = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.executescript("CREATE TABLE invoices(code TEXT); INSERT INTO invoices VALUES('A'),('B'),('A'),('C');")
sys.stdout.buffer.write(connection.serialize())
"#])
        .output()
        .unwrap();
    assert!(
        fixture.status.success(),
        "{}",
        String::from_utf8_lossy(&fixture.stderr)
    );
    for alias in ["rowid", "_rowid_", "oid", "invoices.ROWID"] {
        for retained in [
            format!("SELECT MIN({alias}) FROM invoices GROUP BY code"),
            "1,2,4".into(),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/db",
                &fixture.stdout,
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec(&format!("sqlite3 /db 'DELETE FROM invoices WHERE {alias} NOT IN ({retained}) RETURNING *;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{alias}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, "A\n", "{alias}: {retained}");
            let stored = shell
                .exec("sqlite3 /db 'SELECT rowid,code FROM invoices ORDER BY rowid;'")
                .unwrap();
            assert_eq!(stored.exit_code, 0, "{stored:?}");
            assert_eq!(stored.stdout, "1|A\n2|B\n4|C\n");

            let mut child = Command::new("python3").args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.deserialize(sys.stdin.buffer.read())
assert connection.execute('SELECT rowid,code FROM invoices ORDER BY rowid').fetchall() == [(1,'A'),(2,'B'),(4,'C')]
assert connection.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(
                    &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default()))
                        .unwrap(),
                )
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }
}

#[test]
fn sqlite_delete_rowid_aliases_use_stored_ids_and_integer_primary_keys() {
    for alias in ["rowid", "_rowid_", "oid"] {
        for (schema, values, removed, expected) in [
            ("code TEXT", "('A'),('B'),('C'),('D')", 3, "B\nD\n"),
            (
                "id INTEGER PRIMARY KEY, code TEXT",
                "(10,'A'),(20,'B'),(30,'C'),(40,'D')",
                30,
                "20|B\n40|D\n",
            ),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec_with_options("sqlite3 /db", ExecOptions {
                stdin: Some(format!("CREATE TABLE invoices({schema}); INSERT INTO invoices VALUES{values}; DELETE FROM invoices WHERE code='A';")),
                ..Default::default()
            }).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let result = shell.exec(&format!("sqlite3 /db 'DELETE FROM invoices WHERE {alias}={removed}; SELECT * FROM invoices ORDER BY code;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "{alias}: {schema}");
        }
    }
}

#[test]
fn sqlite_delete_respects_each_shadowed_rowid_alias() {
    for shadow in ["RoWiD", "_RoWiD_", "OiD"] {
        for alias in ["rowid", "_rowid_", "oid"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE t({shadow} INTEGER, value); INSERT INTO t VALUES(2,10),(1,20); DELETE FROM t WHERE {alias}=1; SELECT value FROM t;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                result.stdout,
                if alias.eq_ignore_ascii_case(shadow) {
                    "10\n"
                } else {
                    "20\n"
                },
                "{shadow}: {alias}"
            );
        }
    }
}

#[test]
fn sqlite_delete_correlates_outer_rowids_without_replacing_inner_rowids() {
    for alias in ["rowid", "_rowid_", "oid"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE invoices(code); CREATE TABLE keep(value); INSERT INTO invoices VALUES(10),(20); INSERT INTO keep VALUES(99); DELETE FROM invoices WHERE EXISTS (SELECT 1 FROM keep WHERE keep.{alias}=invoices.{alias}); SELECT rowid,code FROM invoices;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "2|20\n", "{alias}");
    }
}
