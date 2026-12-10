use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn exact_integer_delete_preserves_adjacent_persisted_invoice() {
    let fixture = Command::new("python3")
        .args(["-c", r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.executescript("CREATE TABLE invoices(id INTEGER PRIMARY KEY,item TEXT); INSERT INTO invoices VALUES(9007199254740992,'keep'),(9007199254740993,'remove');")
sys.stdout.buffer.write(db.serialize())
"#])
        .output()
        .unwrap();
    assert!(
        fixture.status.success(),
        "{}",
        String::from_utf8_lossy(&fixture.stderr)
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/queue.db",
        &fixture.stdout,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /queue.db 'DELETE FROM invoices WHERE id=9007199254740993;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let mut oracle = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
assert db.execute('SELECT id,item FROM invoices').fetchall() == [(9007199254740992, 'keep')]
"#,
        ])
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    oracle
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/queue.db",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
    let output = oracle.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn integer_predicates_and_joins_distinguish_adjacent_ids() {
    for (low, high) in [
        (100_i64, 101_i64),
        (9007199254740992, 9007199254740993),
        (-9007199254740993, -9007199254740992),
        (i64::MAX - 1, i64::MAX),
        (i64::MIN, i64::MIN + 1),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!("sqlite3 /db 'CREATE TABLE invoices(id INTEGER PRIMARY KEY); INSERT INTO invoices VALUES({low}),({high});'")).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        for predicate in [
            format!("id={high}"),
            format!("id!={low}"),
            format!("id>{low}"),
            format!("id>={high}"),
            format!("id<{high}"),
            format!("id<={low}"),
            format!("id BETWEEN {high} AND {high}"),
            format!("id IN ({high})"),
        ] {
            let result = shell
                .exec(&format!(
                    "sqlite3 /db 'SELECT count(*) FROM invoices WHERE {predicate};'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "1\n", "{low}, {high}: {predicate}");
        }
        let joined = shell
            .exec("sqlite3 /db 'SELECT count(*) FROM invoices a JOIN invoices b ON a.id=b.id;'")
            .unwrap();
        assert_eq!(joined.exit_code, 0, "{joined:?}");
        assert_eq!(joined.stdout, "2\n", "{low}, {high}");
    }
}
