use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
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
fn renamed_invoice_key_accepts_payment_in_independent_sqlite() {
    for key in ["id INTEGER PRIMARY KEY", "id INTEGER, PRIMARY KEY(id)"] {
        for imported in [true, false] {
            let setup = format!(
                "CREATE TABLE invoice({key}); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7);"
            );
            let (mut shell, fs) = Shell::with_memory_fs();
            if imported {
                let database = python(
                    "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
                    setup.as_bytes(),
                );
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &database,
                    &Default::default(),
                ))
                .unwrap();
            } else {
                let result = shell
                    .exec(&format!("sqlite3 /ledger.db '{setup}'"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let migration = shell
                .exec_with_options(
                    "sqlite3 ledger.db 'ALTER TABLE INVOICE RENAME COLUMN ID TO number;'",
                    ExecOptions {
                        cwd: Some("/".into()),
                        env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(migration.exit_code, 0, "{migration:?}");
            assert_eq!(migration.stderr, "");
            assert!(!migration.used_typescript_bridge);
            python(
                r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
schema=dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='table'"))
assert 'PRIMARY KEY' in schema['invoice'].upper(), schema
assert c.execute('PRAGMA table_info(invoice)').fetchall()==[(0,'number','INTEGER',0,None,1)], schema
assert c.execute('PRAGMA foreign_key_list(payment)').fetchall()==[(0,0,'invoice','invoice_id','number','NO ACTION','NO ACTION','NONE')], schema
c.execute('PRAGMA foreign_keys=ON')
c.execute('INSERT INTO payment VALUES(7)')
assert c.execute('SELECT invoice_id FROM payment').fetchall()==[(7,)]
try:
    c.execute('INSERT INTO payment VALUES(8)')
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError('foreign key enforcement lost')
c.execute('INSERT INTO invoice DEFAULT VALUES')
assert c.execute('SELECT rowid,number FROM invoice ORDER BY number').fetchall()==[(7,7),(8,8)]
"#,
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default(),
                ))
                .unwrap(),
            );
            let valid = shell.exec("sqlite3 /ledger.db 'PRAGMA foreign_keys=ON; INSERT INTO payment VALUES(7); SELECT invoice_id FROM payment; PRAGMA foreign_key_check;'").unwrap();
            assert_eq!(
                (
                    valid.exit_code,
                    valid.stdout.as_str(),
                    valid.stderr.as_str()
                ),
                (0, "7\n", "")
            );
            let invalid = shell
                .exec("sqlite3 /ledger.db 'PRAGMA foreign_keys=ON; INSERT INTO payment VALUES(8);'")
                .unwrap();
            assert_eq!(invalid.exit_code, 1, "{invalid:?}");
            assert!(
                invalid.stderr.contains("FOREIGN KEY constraint failed"),
                "{invalid:?}"
            );
        }
    }
}

#[test]
fn renamed_composite_key_preserves_reference_scope_and_actions() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec(r#"sqlite3 /ledger.db <<'SQL'
CREATE TABLE other(id INTEGER PRIMARY KEY);
INSERT INTO other VALUES(9);
CREATE TABLE invoice(region TEXT COLLATE NOCASE, id INTEGER, parent INTEGER REFERENCES other(id), PRIMARY KEY(region,id)) WITHOUT ROWID;
CREATE TABLE payment(region TEXT, id INTEGER, note TEXT DEFAULT 'id', FOREIGN KEY(region,id) REFERENCES invoice(region,id) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE unrelated(id INTEGER REFERENCES other(id));
INSERT INTO invoice VALUES('West',7,9);
ALTER TABLE invoice RENAME COLUMN id TO number;
PRAGMA foreign_keys=ON;
INSERT INTO payment(region,id) VALUES('west',7);
SQL"#).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(payment)')]==[('region','region'),('id','number')]
assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(invoice)')]==[('parent','id')]
assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(unrelated)')]==[('id','id')]
schema=dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='table'"))
assert 'WITHOUT ROWID' in schema['invoice'], schema
assert 'DEFERRABLE INITIALLY DEFERRED' in schema['payment'], schema
assert c.execute('SELECT * FROM payment').fetchall()==[('west',7,'id')]
c.execute('PRAGMA foreign_keys=ON')
c.execute('UPDATE invoice SET number=8')
assert c.execute('SELECT id FROM payment').fetchall()==[(8,)]
c.execute('DELETE FROM invoice')
assert c.execute('SELECT * FROM payment').fetchall()==[]
"#,
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn renamed_self_reference_and_implicit_parent_key_survive_reopening() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE invoice(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES invoice(id)); CREATE TABLE payment(id INTEGER REFERENCES invoice); INSERT INTO invoice VALUES(7,NULL); ALTER TABLE invoice RENAME COLUMN id TO number; PRAGMA foreign_keys=ON; INSERT INTO invoice VALUES(8,7); INSERT INTO payment VALUES(8);'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('PRAGMA foreign_key_check').fetchall()==[]
assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(invoice)')]==[('parent','number')]
assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(payment)')]==[('id',None)]
c.execute('PRAGMA foreign_keys=ON')
c.execute('INSERT INTO invoice VALUES(9,8)')
c.execute('INSERT INTO payment VALUES(9)')
"#,
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
    );
}

#[test]
fn rollback_restores_parent_and_child_key_names() {
    for transaction in [
        "BEGIN; ALTER TABLE invoice RENAME COLUMN id TO number; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME COLUMN id TO number; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE invoice(id INTEGER PRIMARY KEY); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7); {transaction} PRAGMA foreign_keys=ON; INSERT INTO payment VALUES(7);'")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        python(
            r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('PRAGMA table_info(invoice)').fetchone()[1]=='id'
assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[4]=='id'
c.execute('PRAGMA foreign_keys=ON')
c.execute('INSERT INTO payment VALUES(7)')
"#,
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        );
    }
}

#[test]
fn quoted_parent_key_name_preserves_literals_and_constraint_names() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec(
            r#"sqlite3 /db <<'SQL'
CREATE TABLE invoice(id INTEGER CONSTRAINT id PRIMARY KEY, label TEXT DEFAULT 'id', CHECK(id > 0));
CREATE TABLE payment(id INTEGER REFERENCES invoice(id), label TEXT DEFAULT 'id');
INSERT INTO invoice(id) VALUES(7);
ALTER TABLE invoice RENAME COLUMN id TO "invoice number";
SQL"#,
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('SELECT * FROM invoice').fetchall()==[(7,'id')]
assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[4]=='invoice number'
assert 'CONSTRAINT id PRIMARY KEY' in c.execute("SELECT sql FROM sqlite_schema WHERE name='invoice'").fetchone()[0]
c.execute('PRAGMA foreign_keys=ON')
c.execute('INSERT INTO payment(id) VALUES(7)')
assert c.execute('SELECT * FROM payment').fetchall()==[(7,'id')]
"#,
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
    );
}

#[test]
fn quoted_parent_table_preserves_key_and_storage_types_after_later_write() {
    let database = python(
        r#"import sqlite3,sys
c=sqlite3.connect(':memory:')
c.executescript('CREATE TABLE "invoice"(id INTEGER PRIMARY KEY,label TEXT); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7,\'invoice\');')
sys.stdout.buffer.write(c.serialize())"#,
        &[],
    );
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/ledger.db",
        &database,
        &Default::default(),
    ))
    .unwrap();
    let migration = shell
        .exec("sqlite3 /ledger.db 'ALTER TABLE invoice RENAME COLUMN id TO number;'")
        .unwrap();
    assert_eq!((migration.exit_code, migration.stderr.as_str()), (0, ""));
    let later = shell
        .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT);'")
        .unwrap();
    assert_eq!((later.exit_code, later.stderr.as_str()), (0, ""));
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('SELECT number,typeof(number),label FROM invoice').fetchall()==[(7,'integer','invoice')]
assert c.execute('PRAGMA table_info(invoice)').fetchone()[5]==1
c.execute('PRAGMA foreign_keys=ON')
c.execute('INSERT INTO payment VALUES(7)')
"#,
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap(),
    );
}

#[test]
fn renamed_csv_column_keeps_numeric_looking_text() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.csv",
        b"id,label\n0012,invoice\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /db <<'SQL'\n.mode csv\n.import /data.csv invoice\nALTER TABLE invoice RENAME COLUMN id TO number;\n.mode json\nSELECT number,label FROM invoice;\nSQL").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "[{\"number\":\"0012\",\"label\":\"invoice\"}]\n"
    );
    python(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('SELECT number,typeof(number),label FROM invoice').fetchall()==[('0012','text','invoice')]
"#,
        &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
    );
}
