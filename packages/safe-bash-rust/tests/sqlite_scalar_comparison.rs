use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn scalar_comparison_delete_preserves_persisted_invoices() {
    let fixture = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
connection = sqlite3.connect(':memory:')
connection.executescript("CREATE TABLE invoices(id INTEGER PRIMARY KEY,item TEXT); INSERT INTO invoices VALUES(1,'old'),(2,'keep');")
sys.stdout.buffer.write(connection.serialize())
"#])
        .output()
        .unwrap();
    assert!(fixture.status.success(), "{fixture:?}");

    for predicate in [
        "id <> (SELECT max(id) FROM invoices)",
        "id <> (SELECT 2)",
        "id = (SELECT 2)",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/db",
            &fixture.stdout,
            &Default::default(),
        ))
        .unwrap();
        let delete = format!("DELETE FROM invoices WHERE {predicate};");
        let result = shell.exec(&format!("sqlite3 /db '{delete}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "");

        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
data = sys.stdin.buffer.read()
original_size = int(sys.argv[2])
control = sqlite3.connect(':memory:')
control.deserialize(data[:original_size])
control.execute(sys.argv[1])
stored = sqlite3.connect(':memory:')
stored.deserialize(data[original_size:])
actual = stored.execute('SELECT id,item FROM invoices ORDER BY id').fetchall()
expected = control.execute('SELECT id,item FROM invoices ORDER BY id').fetchall()
assert actual == expected, (actual, expected)
assert stored.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
                &delete,
                &fixture.stdout.len().to_string(),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let input = reader.stdin.as_mut().unwrap();
        input.write_all(&fixture.stdout).unwrap();
        input
            .write_all(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            )
            .unwrap();
        let output = reader.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{predicate}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn scalar_comparisons_select_and_update_matching_rows() {
    for (predicate, expected) in [
        ("id <> (SELECT max(id) FROM invoices)", "1\n"),
        ("id = (SELECT 2)", "2\n"),
        ("id != (SELECT 2)", "1\n"),
        ("id < (SELECT 2)", "1\n"),
        ("id <= (SELECT 2)", "1\n2\n"),
        ("id > (SELECT 1)", "2\n"),
        ("id >= (SELECT 2)", "2\n"),
        ("(SELECT 2) = id", "2\n"),
        ("((id)) = ((select 2))", "2\n"),
        ("id = (SELECT coalesce(NULL,2))", "2\n"),
        ("id = (SELECT id FROM invoices ORDER BY id DESC)", "2\n"),
        ("id <> (SELECT NULL)", ""),
        ("id = (SELECT id FROM invoices WHERE id=99)", ""),
        ("id <> (SELECT id FROM invoices WHERE id=99)", ""),
        ("id = (SELECT invoices.id)", "1\n2\n"),
        ("(id,2) = ((SELECT 2),2)", "2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /db",
                ExecOptions {
                    stdin: Some(format!(
                        "CREATE TABLE invoices(id INTEGER PRIMARY KEY,marked INT); \
                 INSERT INTO invoices VALUES(1,0),(2,0); \
                 SELECT id FROM invoices WHERE {predicate} ORDER BY id; \
                 UPDATE invoices SET marked=1 WHERE {predicate}; \
                 SELECT id FROM invoices WHERE marked=1 ORDER BY id;"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{predicate}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected.repeat(2), "{predicate}");
    }
}
