use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
fn renamed_primary_key_preserves_foreign_keys_in_independent_sqlite() {
    for (setup, migration, inspect) in [
        (
            "CREATE TABLE invoice(id INTEGER PRIMARY KEY); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7);",
            "ALTER TABLE invoice RENAME COLUMN id TO number;",
            "assert c.execute('PRAGMA table_info(invoice)').fetchall()==[(0,'number','INTEGER',0,None,1)]\nassert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[4]=='number'\nc.execute('INSERT INTO payment VALUES(7)')\nassert c.execute('SELECT invoice_id FROM payment').fetchall()==[(7,)]",
        ),
        (
            "CREATE TABLE invoice(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES invoice(id), label TEXT DEFAULT 'id'); CREATE TABLE payment(id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7,NULL,'id');",
            "ALTER TABLE INVOICE RENAME COLUMN ID TO number;",
            "assert c.execute('PRAGMA foreign_key_list(invoice)').fetchone()[4]=='number'\nassert c.execute('PRAGMA table_info(payment)').fetchone()[1]=='id'\nc.execute('INSERT INTO payment VALUES(7)')\nc.execute('INSERT INTO invoice(parent) VALUES(7)')\nassert c.execute('SELECT number,label FROM invoice ORDER BY number').fetchall()==[(7,'id'),(8,'id')]",
        ),
        (
            "CREATE TABLE invoice(id INTEGER PRIMARY KEY); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7);",
            "ALTER TABLE invoice RENAME COLUMN id TO number; ALTER TABLE payment RENAME COLUMN invoice_id TO invoice_number;",
            "assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[3:5]==('invoice_number','number')\nc.execute('INSERT INTO payment VALUES(7)')",
        ),
    ] {
        let pristine = python(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            setup.as_bytes(),
        );
        let inspect = format!(
            "c.execute('PRAGMA foreign_keys=ON')\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\n{inspect}\nassert c.execute('PRAGMA foreign_key_check').fetchall()==[]"
        );
        python(
            &format!(
                "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nc.executescript({migration:?})\n{inspect}"
            ),
            &pristine,
        );
        for imported in [true, false] {
            let fs = Arc::new(MemoryVfs::new());
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    cwd: Some("/".into()),
                    env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                },
            );
            if imported {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &pristine,
                    &Default::default(),
                ))
                .unwrap();
            } else {
                let result = shell
                    .exec(&format!("sqlite3 /ledger.db <<'SQL'\n{setup}\nSQL"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let result = shell
                .exec(&format!("sqlite3 /ledger.db <<'SQL'\n{migration}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            for rewrite in [false, true] {
                if rewrite {
                    let result = shell
                        .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT);'")
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                }
                python(
                    &format!(
                        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\n{inspect}"
                    ),
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default(),
                    ))
                    .unwrap(),
                );
            }
        }
    }
}

#[test]
fn renamed_foreign_keys_enforce_in_memory_and_roll_back() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(
            "sqlite3 :memory: <<'SQL'\nPRAGMA foreign_keys=ON;
CREATE TABLE invoice(id INTEGER PRIMARY KEY);
CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id));
INSERT INTO invoice VALUES(7);
BEGIN;
ALTER TABLE invoice RENAME COLUMN id TO discarded;
ROLLBACK;
ALTER TABLE invoice RENAME COLUMN id TO number;
INSERT INTO payment VALUES(7);
SELECT number FROM invoice;
INSERT INTO payment VALUES(8);
SQL",
        )
        .unwrap();
    assert_eq!(result.stdout, "7\n");
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("FOREIGN KEY constraint failed"),
        "{result:?}"
    );
}
