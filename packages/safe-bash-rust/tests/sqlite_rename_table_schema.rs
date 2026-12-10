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
fn renamed_table_indexes_are_readable_by_independent_sqlite() {
    for (old, new) in [("invoice", "bill"), ("invoice ledger", "paid bills")] {
        let setup = format!(
            r#"
CREATE TABLE "{old}"(amount INT, invoice TEXT UNIQUE);
INSERT INTO "{old}" VALUES(40,'invoice'),(50,'other');
CREATE INDEX by_amount ON "{old}"(amount);
CREATE UNIQUE INDEX unique_amount ON "{old}"(amount DESC);
CREATE INDEX expression_index ON "{old}"(lower(invoice)) WHERE invoice='invoice';
CREATE TABLE unrelated(note TEXT);
INSERT INTO unrelated VALUES('invoice');
"#
        );
        for imported in [true, false] {
            let (mut shell, fs) = Shell::with_memory_fs();
            if imported {
                let bytes = python(
                    "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
                    setup.as_bytes(),
                );
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &bytes,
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
                .exec(&format!(
                    "sqlite3 /ledger.db 'ALTER TABLE \"{}\" RENAME TO \"{new}\";'",
                    old.to_uppercase()
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            python(
                &format!(
                    r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('SELECT amount FROM "{new}" INDEXED BY by_amount WHERE amount=40').fetchall()==[(40,)]
assert c.execute('SELECT amount FROM "{new}" INDEXED BY unique_amount ORDER BY amount DESC').fetchall()==[(50,),(40,)]
assert c.execute("SELECT amount FROM \"{new}\" INDEXED BY expression_index WHERE invoice='invoice'").fetchall()==[(40,)]
assert c.execute('SELECT DISTINCT tbl_name FROM sqlite_schema WHERE type=\'index\'').fetchall()==[('{new}',)]
assert c.execute('SELECT note FROM unrelated').fetchall()==[('invoice',)]
assert c.execute("SELECT sql FROM sqlite_schema WHERE name='sqlite_autoindex_{new}_1'").fetchall()==[(None,)]
try:
    c.execute('INSERT INTO "{new}" VALUES(40,\'duplicate\')')
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError('unique index lost')
"#
                ),
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default(),
                ))
                .unwrap(),
            );
            let reopened = shell.exec(&format!("sqlite3 /ledger.db 'INSERT INTO \"{new}\" VALUES(60,\"third\"); SELECT amount FROM \"{new}\" ORDER BY amount;'")).unwrap();
            assert_eq!(reopened.exit_code, 0, "{reopened:?}");
            assert_eq!(reopened.stdout, "40\n50\n60\n");
        }
    }
}

#[test]
fn renamed_table_trigger_keeps_owner_and_fires_after_reopening() {
    for new in ["bill", "paid bills"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE audit(amount INT); CREATE TRIGGER invoice_audit AFTER UPDATE OF amount ON invoice WHEN NEW.amount>OLD.amount BEGIN INSERT INTO audit VALUES(NEW.amount); END;\nSQL").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let renamed = shell.exec(&format!("sqlite3 /ledger.db 'ALTER TABLE invoice RENAME TO \"{new}\"; UPDATE \"{new}\" SET amount=50;'")).unwrap();
        assert_eq!(renamed.exit_code, 0, "{renamed:?}");
        python(
            &format!(
                r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute("SELECT tbl_name FROM sqlite_schema WHERE name='invoice_audit'").fetchall()==[('{new}',)]
assert c.execute('SELECT amount FROM audit').fetchall()==[(50,)]
c.execute('UPDATE "{new}" SET amount=60')
assert c.execute('SELECT amount FROM audit').fetchall()==[(50,),(60,)]
"#
            ),
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
        );
        let reopened = shell
            .exec(&format!(
                "sqlite3 /ledger.db 'UPDATE \"{new}\" SET amount=70; SELECT amount FROM audit;'"
            ))
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stdout, "50\n70\n");
    }
}

#[test]
fn rollback_restores_index_and_trigger_owners() {
    for transaction in [
        "BEGIN; ALTER TABLE invoice RENAME TO bill; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME TO bill; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX by_amount ON invoice(amount); CREATE TABLE audit(amount INT); CREATE TRIGGER invoice_audit AFTER UPDATE ON invoice BEGIN INSERT INTO audit VALUES(NEW.amount); END; {transaction} UPDATE invoice SET amount=50;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        python(
            r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('SELECT amount FROM invoice INDEXED BY by_amount WHERE amount=50').fetchall()==[(50,)]
assert c.execute('SELECT amount FROM audit').fetchall()==[(50,)]
assert c.execute("SELECT tbl_name FROM sqlite_schema WHERE name IN ('by_amount','invoice_audit')").fetchall()==[('invoice',),('invoice',)]
"#,
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
        );
    }
}
