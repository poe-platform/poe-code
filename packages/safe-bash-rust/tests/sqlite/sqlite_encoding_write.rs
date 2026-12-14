use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

fn python(script: &str, input: &[u8]) -> Vec<u8> {
    let mut child = Command::new("python3")
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn unrelated_write_preserves_encoding_and_export_checkpoint() {
    // Pristine query output recorded with Python SQLite 3.45.1.
    for (encoding, expected) in [
        ("UTF-8", "[('UTF-8',)]\n[(3,), (1,)]\n"),
        ("UTF-16le", "[('UTF-16le',)]\n[(3,)]\n"),
        ("UTF-16be", "[('UTF-16be',)]\n[(3,), (1,)]\n"),
    ] {
        let pristine = python(
            r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.execute("PRAGMA encoding='" + sys.stdin.read() + "'")
c.executescript("""
CREATE TABLE invoices(id INTEGER PRIMARY KEY, code TEXT);
INSERT INTO invoices VALUES(1,char(256)),(2,'A'),(3,'B');
CREATE INDEX by_code ON invoices(code);
""")
sys.stdout.buffer.write(c.serialize())
"#,
            encoding.as_bytes(),
        );
        let check = r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
print(c.execute('PRAGMA encoding').fetchall())
print(c.execute("SELECT id FROM invoices WHERE code > 'A' ORDER BY code").fetchall())
assert c.execute('SELECT id,code FROM invoices ORDER BY id').fetchall() == [(1,'Ā'),(2,'A'),(3,'B')]
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#;
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &pristine,
            &Default::default(),
        ))
        .unwrap();
        for sql in [
            "CREATE TABLE unrelated(note TEXT); INSERT INTO unrelated VALUES(1);",
            "BEGIN; INSERT INTO unrelated VALUES(2); ROLLBACK; INSERT INTO unrelated VALUES(3);",
        ] {
            let result = shell.exec(&format!("sqlite3 /ledger.db '{sql}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(python(check, &bytes), expected.as_bytes(), "{encoding}");
            assert_eq!(&bytes[56..60], &pristine[56..60], "{encoding}");
        }
    }
}

#[test]
fn encoded_tables_and_indexes_preserve_unicode_order_and_overflow() {
    for encoding in ["UTF-8", "UTF-16le", "UTF-16be"] {
        let pristine = python(
            r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.execute("PRAGMA encoding='" + sys.stdin.read() + "'")
c.executescript('''
CREATE TABLE "café"(id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, data BLOB);
CREATE INDEX descending ON "café"(code DESC);
CREATE INDEX nocase ON "café"(code COLLATE NOCASE);
CREATE INDEX rtrim ON "café"(code COLLATE RTRIM);
CREATE TABLE keyed(code TEXT PRIMARY KEY, id INTEGER UNIQUE) WITHOUT ROWID;
CREATE INDEX secondary ON keyed(id, code DESC);
CREATE VIEW original AS SELECT code FROM "café";
''')
texts = ['Ā', 'A', 'B', 'a', 'a ', '\ue000', '😀', '', '漢字'*3000]
texts += [chr(256 + i) + 'café😀' + str(i) for i in range(300)]
c.executemany('INSERT INTO "café"(code,data) VALUES(?,?)', [(s, b'\x00\xff') for s in texts])
c.executemany('INSERT INTO keyed VALUES(?,?)', [(s,i) for i,s in enumerate(texts)])
c.commit()
sys.stdout.buffer.write(c.serialize())
"#,
            encoding.as_bytes(),
        );
        let check = r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
print(c.execute('PRAGMA encoding').fetchall())
check = c.execute('PRAGMA integrity_check').fetchall()
assert check == [('ok',)], check
for index, collation, direction in [
    ('sqlite_autoindex_café_1', 'BINARY', 'ASC'),
    ('descending', 'BINARY', 'DESC'),
    ('nocase', 'NOCASE', 'ASC'),
    ('rtrim', 'RTRIM', 'ASC'),
]:
    query = f'SELECT id,code,data FROM "café" {{}} ORDER BY code COLLATE {collation} {direction},id'
    indexed = c.execute(query.format(f'INDEXED BY "{index}"')).fetchall()
    assert indexed == c.execute(query.format('NOT INDEXED')).fetchall(), index
    print(indexed)
print(c.execute('SELECT code,id FROM keyed ORDER BY code').fetchall())
print(c.execute('SELECT code,id FROM keyed INDEXED BY secondary ORDER BY id').fetchall())
print(c.execute('SELECT code FROM original ORDER BY code').fetchall())
print(c.execute("SELECT seq FROM sqlite_sequence WHERE name='café'").fetchall())
"#;
        let expected = python(check, &pristine);
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/records.db",
            &pristine,
            &Default::default(),
        ))
        .unwrap();
        for sql in [
            "CREATE TABLE unrelated(note TEXT);",
            "INSERT INTO unrelated VALUES(7);",
        ] {
            let result = shell.exec(&format!("sqlite3 /records.db '{sql}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let actual = python(
                check,
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/records.db",
                    &Default::default(),
                ))
                .unwrap(),
            );
            assert!(
                actual == expected,
                "{encoding}: exported rows or ordering changed"
            );
        }
    }
}
