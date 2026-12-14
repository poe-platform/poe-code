use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_intersect_deduplicates_complete_rows_before_order_and_limit() {
    for (query, expected) in [
        ("SELECT a FROM t INTERSECT SELECT 7", "7\n"),
        (
            "SELECT a,b FROM t INTERSECT SELECT a,b FROM t",
            "7|1\n7|2\n8|3\n",
        ),
        ("SELECT a,b FROM t INTERSECT SELECT 7,2", "7|2\n"),
        ("SELECT a,b FROM t INTERSECT SELECT 7,3", ""),
        ("SELECT a FROM t INTERSECT SELECT a FROM t WHERE a=9", ""),
        (
            "SELECT a,b FROM t INTERSECT SELECT a,b FROM t ORDER BY b DESC LIMIT 1 OFFSET 1",
            "7|2\n",
        ),
        ("SELECT NULL FROM t INTERSECT SELECT NULL", "\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!(
            "sqlite3 :memory: 'CREATE TABLE t(a,b); INSERT INTO t VALUES(8,3),(8,3),(7,2),(7,1),(7,2); {query};'"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {result:?}");
        assert_eq!(result.stdout, expected, "{query}");
        assert_eq!(result.stderr, "", "{query}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_intersect_posts_one_invoice_in_an_independently_reopened_database() {
    let sql = "CREATE TABLE receipts(id INTEGER); INSERT INTO receipts VALUES(7),(7); CREATE TABLE invoices(id INTEGER); INSERT INTO invoices VALUES(7); CREATE TABLE posted(id INTEGER); INSERT INTO posted SELECT id FROM receipts INTERSECT SELECT id FROM invoices;";
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "sqlite3 /db",
            ExecOptions {
                stdin: Some(sql.into()),
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    let mut reader = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
control = sqlite3.connect(':memory:')
control.executescript(sys.argv[1])
control_bytes = control.serialize()
for data in [control_bytes, sys.stdin.buffer.read()]:
    db = sqlite3.connect(':memory:')
    db.deserialize(data)
    rows = db.execute('SELECT id FROM posted').fetchall()
    assert rows == [(7,)], rows
    assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
            sql,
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
        "{}",
        String::from_utf8_lossy(&checked.stderr)
    );
}
