use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_rewrite_preserves_real_storage_and_division() {
    // Python 3.11+ provides an independent SQLite reader/writer entirely in memory.
    let fixture = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.executescript('''
CREATE TABLE s(x);
INSERT INTO s VALUES(4503599627370496.0),(-4503599627370496.0),
    (1000000000000000.0),(999999999999999.0),(1.0),(1.5),
    (1e100),(-1e100),(1e-100),(4503599627370496);
''')
sys.stdout.buffer.write(db.serialize())
"#,
        ])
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
        b"/records.db",
        &fixture.stdout,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    let mut reader = Command::new("python3")
        .args([
            "-c",
            r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
rows = db.execute('SELECT typeof(x),typeof(x/3),x,x/3 FROM s').fetchall()
values = [4503599627370496.0, -4503599627370496.0, 1e15, 999999999999999.0,
          1.0, 1.5, 1e100, -1e100, 1e-100]
assert rows[:-1] == [('real', 'real', x, x / 3) for x in values], rows
assert rows[-1] == ('integer', 'integer', 4503599627370496, 1501199875790165), rows[-1]
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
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
