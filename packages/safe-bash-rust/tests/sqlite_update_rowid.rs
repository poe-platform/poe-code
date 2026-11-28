use safe_bash_rust::{SafeBashFs, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn update_hidden_rowids_preserves_persisted_invoices() {
    let fixture = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.executescript("CREATE TABLE invoices(status TEXT); INSERT INTO invoices(rowid,status) VALUES(2,'paid'),(8,'pending');")
sys.stdout.buffer.write(connection.serialize())
"#])
        .output().unwrap();
    assert!(fixture.status.success());
    for alias in ["rowid", "_rowid_", "oid", "invoices.ROWID"] {
        for (predicate, expected) in [("<>2", "2|paid\n8|void\n"), ("=2", "2|void\n8|pending\n")] {
            let (mut shell, fs) = Shell::with_memory_fs();
            fs.write_file("/db", &fixture.stdout).unwrap();
            let result = shell
                .exec(&format!(
                    "sqlite3 /db \"UPDATE invoices SET status='void' WHERE {alias}{predicate};\""
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            let mut reader = Command::new("python3")
                .args([
                    "-c",
                    r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.deserialize(sys.stdin.buffer.read())
for row in connection.execute('SELECT rowid,status FROM invoices ORDER BY rowid'):
    print('|'.join(map(str,row)))
assert connection.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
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
                .write_all(&fs.read_file("/db").unwrap())
                .unwrap();
            let output = reader.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_eq!(
                String::from_utf8_lossy(&output.stdout),
                expected,
                "{alias}{predicate}"
            );
        }
    }
}

#[test]
fn update_rowid_aliases_respect_primary_keys_and_shadowed_columns() {
    for alias in ["rowid", "_rowid_", "oid"] {
        for (schema, values, predicate, expected) in [
            (
                "id INTEGER PRIMARY KEY, value",
                "(2,10),(8,20)",
                8,
                "2|10\n8|8\n",
            ),
            ("value", "(10),(20)", 2, "10\n2\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE t({schema}); INSERT INTO t VALUES{values}; UPDATE t AS target SET value=target.{alias} WHERE target.{alias}={predicate}; SELECT * FROM t;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "{schema}: {alias}");
        }
        for shadow in ["RoWiD", "_RoWiD_", "OiD"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE t({shadow} INTEGER, value); INSERT INTO t VALUES(2,10),(1,20); UPDATE t SET value=99 WHERE {alias}=1; SELECT value FROM t;'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                result.stdout,
                if alias.eq_ignore_ascii_case(shadow) {
                    "10\n99\n"
                } else {
                    "99\n20\n"
                }
            );
        }
    }
}

#[test]
fn update_from_uses_target_rowid_without_changing_returning_columns() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE t(value); INSERT INTO t VALUES(10),(20); CREATE TABLE source(id, value); INSERT INTO source VALUES(2,99); UPDATE t SET value=source.value FROM source WHERE t.rowid=source.id RETURNING *; SELECT * FROM t;' ").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "99\n10\n99\n");
}
