use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn extrema_preserve_exact_integers() {
    for values in [
        "9007199254740995",
        "-9007199254740995",
        "9223372036854775807",
        "-9223372036854775808",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: 'CREATE TABLE invoices(id INTEGER); INSERT INTO invoices VALUES({values}); SELECT min(id),max(id),sum(id) FROM invoices;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("{values}|{values}|{values}\n"));
    }
}

#[test]
fn extrema_select_original_values_and_skip_nulls() {
    for (values, expected) in [
        (
            "(9007199254740993),(9007199254740992),(NULL)",
            "9007199254740992|9007199254740993\n",
        ),
        (
            "(-9007199254740992),(-9007199254740993)",
            "-9007199254740993|-9007199254740992\n",
        ),
        ("(1.5),(2.5),(NULL)", "1.5|2.5\n"),
        ("(NULL),(NULL)", "|\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: 'CREATE TABLE t(v); INSERT INTO t VALUES{values}; SELECT min(v),max(v) FROM t;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn persisted_checkpoint_matches_sqlite() {
    let fixture = Command::new("python3").args(["-c", r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.executescript('CREATE TABLE invoices(id INTEGER PRIMARY KEY); INSERT INTO invoices VALUES(9007199254740995);')
sys.stdout.buffer.write(db.serialize())
"#]).output().unwrap();
    assert!(fixture.status.success());
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/queue.db",
        &fixture.stdout,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /queue.db 'CREATE TABLE checkpoint AS SELECT max(id) AS last_id, min(id) AS first_id FROM invoices;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let mut oracle = Command::new("python3").args(["-c", r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
assert db.execute('SELECT last_id, typeof(last_id), first_id, typeof(first_id) FROM checkpoint').fetchall() == [(9007199254740995, 'integer', 9007199254740995, 'integer')]
"#]).stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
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
