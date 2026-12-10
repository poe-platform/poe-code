use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn unrelated_write_preserves_without_rowid_tables() {
    let fixture = Command::new("python3").args(["-c", r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.executescript("""
CREATE TABLE t(a TEXT,b INT,amount,PRIMARY KEY(a,b)) WITHOUT ROWID;
INSERT INTO t VALUES('a',1,20),('b',2,50);
CREATE TABLE reordered(amount, b INT, a TEXT COLLATE NOCASE, PRIMARY KEY(a COLLATE NOCASE DESC,b)) WITHOUT ROWID;
CREATE INDEX by_amount ON reordered(amount);
CREATE TABLE single(value, id INTEGER PRIMARY KEY DESC) WITHOUT ROWID;
INSERT INTO single VALUES('x',8),('y',2);
CREATE TABLE empty(a PRIMARY KEY) WITHOUT ROWID;
""")
db.executemany('INSERT INTO reordered VALUES(?,?,?)', [(i, i, ('a' if i % 2 else 'B') + str(i)) for i in range(600)])
sys.stdout.buffer.write(db.serialize())
"#]).output().unwrap();
    assert!(
        fixture.status.success(),
        "{}",
        String::from_utf8_lossy(&fixture.stderr)
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        &fixture.stdout,
        &Default::default(),
    ))
    .unwrap();
    let before = shell
        .exec("sqlite3 /records.db 'SELECT value,id FROM single ORDER BY id'")
        .unwrap();
    assert_eq!(before.stdout, "y|2\nx|8\n", "{before:?}");
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let mut reader = Command::new("python3").args(["-c", r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('SELECT * FROM t ORDER BY a').fetchall() == [('a',1,20),('b',2,50)]
assert db.execute('SELECT * FROM single ORDER BY id').fetchall() == [('y',2),('x',8)]
assert db.execute('SELECT * FROM empty').fetchall() == []
rows = db.execute('SELECT * FROM reordered ORDER BY amount').fetchall()
assert rows == [(i,i,('a' if i % 2 else 'B') + str(i)) for i in range(600)], (len(rows), rows[:10], db.execute('PRAGMA integrity_check').fetchall())
assert db.execute('SELECT * FROM separate').fetchall() == [('7',)]
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    reader
        .stdin
        .take()
        .unwrap()
        .write_all(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
    let checked = reader.wait_with_output().unwrap();
    assert!(
        checked.status.success(),
        "{}",
        String::from_utf8_lossy(&checked.stderr)
    );
}
