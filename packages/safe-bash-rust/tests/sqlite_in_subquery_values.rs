use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_in_subquery_delete_preserves_persisted_text_skus() {
    let fixture = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.executescript("CREATE TABLE orders(id INTEGER PRIMARY KEY,sku TEXT); INSERT INTO orders VALUES(1,'0009'),(2,'pending'); CREATE TABLE receipts(sku TEXT); INSERT INTO receipts VALUES('0009');")
sys.stdout.buffer.write(connection.serialize())
"#])
        .output()
        .unwrap();
    assert!(
        fixture.status.success(),
        "{}",
        String::from_utf8_lossy(&fixture.stderr)
    );
    for (operator, expected) in [("NOT IN", "1|0009\n"), ("IN", "2|pending\n")] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/db",
            &fixture.stdout,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'DELETE FROM orders WHERE sku {operator} (SELECT sku FROM receipts);'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        let mut child = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.deserialize(sys.stdin.buffer.read())
assert connection.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
for row in connection.execute('SELECT id,sku FROM orders ORDER BY id'):
    print('|'.join(map(str, row)))
"#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            )
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            expected,
            "{operator}"
        );
    }
}

#[test]
fn sqlite_in_subquery_selection_and_update_preserve_candidate_values() {
    for value in [
        "'0009'",
        "'9.0'",
        "'9e0'",
        "''",
        "' padded '",
        "'a' || char(10) || 'b'",
        "'a|b'",
        "'can''t'",
        "X'30303039'",
        "9",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
            stdin: Some(format!("CREATE TABLE orders(sku, paid); INSERT INTO orders VALUES({value},0),('pending',0); CREATE TABLE receipts(sku); INSERT INTO receipts VALUES({value}); SELECT count(*) FROM orders WHERE sku IN (SELECT sku FROM receipts); SELECT count(*) FROM orders WHERE sku NOT IN (SELECT sku FROM receipts); UPDATE orders SET paid=1 WHERE sku IN (SELECT sku FROM receipts); SELECT paid FROM orders ORDER BY rowid;")),
            ..Default::default()
        }).unwrap();
        assert_eq!(result.exit_code, 0, "{value}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "1\n1\n1\n0\n", "{value}");
    }
}

#[test]
fn sqlite_in_subquery_distinguishes_text_numbers_and_blobs() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
        stdin: Some("CREATE TABLE orders(id,sku); INSERT INTO orders VALUES(1,'9'),(2,9),(3,X'39'),(4,'0009'); CREATE TABLE receipts(sku); INSERT INTO receipts VALUES('9'); SELECT 'in',id FROM orders WHERE sku IN (SELECT sku FROM receipts); SELECT 'not in',id FROM orders WHERE sku NOT IN (SELECT sku FROM receipts) ORDER BY id;".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "in|1\nnot in|2\nnot in|3\nnot in|4\n");
}

#[test]
fn sqlite_in_subquery_applies_column_affinity_without_losing_text_contents() {
    for (left, right, expected) in [
        ("TEXT", "TEXT", "1\n"),
        ("TEXT", "INTEGER", "2\n"),
        ("INTEGER", "TEXT", "2\n"),
        ("", "TEXT", "1\n"),
        ("TEXT", "", "1\n"),
    ] {
        for projection in [
            "SELECT sku FROM receipts",
            "SELECT sku AS receipt FROM receipts",
            "SELECT sku FROM (SELECT sku FROM receipts) AS nested",
            "SELECT sku FROM receipts GROUP BY sku",
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec_with_options("sqlite3 :memory:", ExecOptions {
                stdin: Some(format!("CREATE TABLE orders(sku {left}); INSERT INTO orders VALUES('0009'),(9); CREATE TABLE receipts(sku {right}); INSERT INTO receipts VALUES(9); SELECT count(*) FROM orders WHERE sku IN ({projection});")),
                ..Default::default()
            }).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "{left}: {right}: {projection}");
        }
    }
}
