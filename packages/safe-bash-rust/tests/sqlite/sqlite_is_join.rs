use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_is_join_persists_only_matching_payments() {
    for (operator, payments, expected) in [
        ("IS", "(9,'B'),(10,NULL)", "2|10\n"),
        ("is", "(9,'A'),(10,NULL)", "1|9\n2|10\n"),
        ("IS NOT", "(9,'A'),(10,NULL)", "1|10\n2|9\n"),
        ("=", "(9,'A'),(10,NULL)", "1|9\n"),
    ] {
        let sql = format!(
            "CREATE TABLE invoices(id INTEGER,acct TEXT); \
             INSERT INTO invoices VALUES(1,'A'),(2,NULL); \
             CREATE TABLE payments(id INTEGER,acct TEXT); \
             INSERT INTO payments VALUES{payments}; \
             CREATE TABLE applied(invoice INTEGER,payment INTEGER); \
             INSERT INTO applied SELECT a.id,b.id FROM invoices a \
             JOIN payments b ON a.acct {operator} b.acct;"
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(sql.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{operator}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);

        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
stored = sqlite3.connect(':memory:')
stored.deserialize(sys.stdin.buffer.read())
control = sqlite3.connect(':memory:')
control.executescript(sys.argv[1])
query = 'SELECT invoice,payment FROM applied ORDER BY invoice,payment'
actual = stored.execute(query).fetchall()
assert actual == control.execute(query).fetchall(), actual
assert stored.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
for invoice, payment in actual:
    print(f'{invoice}|{payment}')
"#,
                &sql,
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
        let output = reader.wait_with_output().unwrap();
        assert!(output.status.success(), "{operator}: {output:?}");
        assert_eq!(String::from_utf8(output.stdout).unwrap(), expected);
    }
}
