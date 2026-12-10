use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::Arc;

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
fn dump_restores_generated_columns() {
    let source = python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE entries(net INTEGER, tax INTEGER GENERATED ALWAYS AS(net/10) STORED);
INSERT INTO entries(net) VALUES(70);
CREATE TABLE mixed(first INTEGER AS(net+1) STORED, net INTEGER, tax INTEGER AS(net/10) STORED, "select" TEXT, last INTEGER AS(net+2) STORED);
INSERT INTO mixed(net,"select") VALUES(70,'O''Brien'),(NULL,NULL);
''')
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/db",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..ShellOptions::default()
        },
    );
    let dump = shell.exec("sqlite3 /db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
assert c.execute('SELECT net,tax FROM entries').fetchall() == [(70,7)]
assert c.execute('SELECT * FROM mixed').fetchall() == [(71,70,7,"O'Brien",72),(None,None,None,None,None)]
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
        dump.stdout.as_bytes(),
    );
}

#[test]
fn dump_restores_null_values() {
    let source = python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE invoices(id INTEGER, paid INTEGER, note TEXT);
INSERT INTO invoices VALUES(1,NULL,'NULL'),(2,0,''),(3,1,'O''Brien');
''')
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/db",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            ..ShellOptions::default()
        },
    );
    let dump = shell.exec("sqlite3 /db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
assert c.execute('SELECT count(*),sum(paid IS NULL) FROM invoices').fetchone() == (3,1)
assert c.execute('SELECT * FROM invoices ORDER BY id').fetchall() == [(1,None,'NULL'),(2,0,''),(3,1,"O'Brien")]
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
        dump.stdout.as_bytes(),
    );
}

#[test]
fn dump_preserves_table_constraints() {
    for populated in [false, true] {
        let source = python(
            &format!(
                r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE invoices(code TEXT UNIQUE);
CREATE TABLE ledger(id INTEGER PRIMARY KEY, code TEXT NOT NULL DEFAULT 'pending', amount INTEGER CHECK(amount >= 0), UNIQUE(code, amount));
{}
''')
sys.stdout.buffer.write(c.serialize())
"#,
                if populated {
                    "INSERT INTO invoices VALUES('paid-7');"
                } else {
                    ""
                }
            ),
            &[],
        );
        let vfs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &vfs.fuse(),
            b"/db",
            &source,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(vfs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                ..ShellOptions::default()
            },
        );
        let dump = shell.exec("sqlite3 /db .dump").unwrap();
        assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
        python(
            r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
c.execute("INSERT OR IGNORE INTO invoices VALUES('paid-7')")
c.execute("INSERT OR IGNORE INTO invoices VALUES('paid-7')")
assert c.execute('SELECT count(*) FROM invoices').fetchone() == (1,)
c.execute('INSERT INTO ledger(id, amount) VALUES(1, 5)')
assert c.execute('SELECT code FROM ledger').fetchone() == ('pending',)
for sql in [
    "INSERT INTO ledger VALUES(1, 'other', 6)",
    "INSERT INTO ledger VALUES(2, NULL, 6)",
    "INSERT INTO ledger VALUES(2, 'other', -1)",
    "INSERT INTO ledger VALUES(2, 'pending', 5)",
]:
    try:
        c.execute(sql)
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError('constraint was lost: ' + sql)
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
            dump.stdout.as_bytes(),
        );
    }
}

#[test]
fn dump_restores_schema_objects_after_data() {
    for populated in [false, true] {
        let source = python(
            &format!(
                r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript('''
CREATE TABLE invoices(id INTEGER);
CREATE TABLE posting_log(id INTEGER);
CREATE TRIGGER record_post AFTER INSERT ON invoices BEGIN INSERT INTO posting_log VALUES(NEW.id); END;
CREATE VIEW posted AS SELECT id FROM posting_log;
CREATE UNIQUE INDEX invoice_id ON invoices(id);
{} 
''')
sys.stdout.buffer.write(c.serialize())
"#,
                if populated {
                    "INSERT INTO invoices VALUES(3);"
                } else {
                    ""
                }
            ),
            &[],
        );
        let vfs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &vfs.fuse(),
            b"/db",
            &source,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(vfs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                ..ShellOptions::default()
            },
        );
        let dump = shell.exec("sqlite3 /db .dump").unwrap();
        assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
        python(
            &format!(
                r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
assert c.execute('SELECT count(*) FROM posting_log').fetchone() == ({},)
c.execute('INSERT INTO invoices VALUES(7)')
assert c.execute('SELECT id FROM posting_log WHERE id=7').fetchall() == [(7,)]
assert c.execute('SELECT id FROM posted WHERE id=7').fetchall() == [(7,)]
assert c.execute('SELECT id FROM invoices INDEXED BY invoice_id WHERE id=7').fetchall() == [(7,)]
try:
    c.execute('INSERT INTO invoices VALUES(7)')
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError('unique index was lost')
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
                usize::from(populated)
            ),
            dump.stdout.as_bytes(),
        );
    }
}

#[test]
fn dumped_persistent_invoice_table_keeps_uniqueness_after_native_restore() {
    let source = python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript("CREATE TABLE invoices(code TEXT UNIQUE); INSERT INTO invoices VALUES('paid-7');")
sys.stdout.buffer.write(c.serialize())
"#,
        &[],
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/db",
        &source,
        &Default::default(),
    ))
    .unwrap();
    let dump = shell.exec("sqlite3 /db .dump").unwrap();
    assert_eq!(dump.exit_code, 0, "{dump:?}");
    assert_eq!(dump.stderr, "");
    assert!(!dump.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        source
    );
    let restored = python(
        r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
c.execute("INSERT OR IGNORE INTO invoices VALUES('paid-7')")
print(c.execute('SELECT count(*) FROM invoices').fetchone()[0])
print(c.execute('PRAGMA integrity_check').fetchone()[0])
"#,
        dump.stdout.as_bytes(),
    );
    assert_eq!(restored, b"1\nok\n", "{}", dump.stdout);
}

#[test]
fn dump_preserves_declared_table_constraints_and_options() {
    let schema = "CREATE TABLE invoices(id INTEGER PRIMARY KEY, code TEXT COLLATE NOCASE NOT NULL UNIQUE, amount INTEGER DEFAULT 7 CHECK(amount > 0), FOREIGN KEY(id) REFERENCES accounts(id)) WITHOUT ROWID";
    for persistent in [false, true] {
        let (mut shell, _) = Shell::with_memory_fs();
        let database = if persistent { "/db" } else { ":memory:" };
        let setup = format!(
            "CREATE TABLE accounts(id INTEGER PRIMARY KEY); INSERT INTO accounts VALUES(1),(2),(3); {schema}; INSERT INTO invoices VALUES(1,'paid-7',7);\n"
        );
        let result = shell
            .exec_with_options(
                &format!("sqlite3 {database}"),
                ExecOptions {
                    stdin: Some(if persistent { setup } else { setup + ".dump" }),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let dump = if persistent {
            shell.exec("sqlite3 /db .dump").unwrap()
        } else {
            result
        };
        assert_eq!(dump.exit_code, 0, "{dump:?}");
        assert_eq!(dump.stderr, "");
        assert!(dump.stdout.contains(schema), "{}", dump.stdout);
        python(
            r#"
import sqlite3, sys
c = sqlite3.connect(':memory:')
c.executescript(sys.stdin.read())
c.execute('PRAGMA foreign_keys=ON')
for sql in [
    "INSERT INTO invoices VALUES(2,'PAID-7',7)",
    "INSERT INTO invoices VALUES(2,NULL,7)",
    "INSERT INTO invoices VALUES(1,'other',7)",
    "INSERT INTO invoices VALUES(3,'other',0)",
    "INSERT INTO invoices VALUES(4,'other',7)",
]:
    try:
        c.execute(sql)
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError(sql)
c.execute("INSERT INTO invoices(id,code) VALUES(2,'next')")
assert c.execute('SELECT amount FROM invoices WHERE id=2').fetchone() == (7,)
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
"#,
            dump.stdout.as_bytes(),
        );
    }
}
