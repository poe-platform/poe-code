use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

fn sqlite(script: &str, input: &[u8]) -> Vec<u8> {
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
fn renamed_column_preserves_postings_from_another_tables_trigger() {
    let setup = "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(n INT); CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.n; END;";
    for imported in [true, false] {
        let (mut shell, fs) = Shell::with_memory_fs();
        if imported {
            let bytes = sqlite(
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
                .exec(&format!("sqlite3 /ledger.db '{setup}'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
        }
        let result = shell
            .exec("sqlite3 /ledger.db 'ALTER TABLE invoice RENAME COLUMN amount TO gross;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let exported = sqlite(
            r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
c.execute('INSERT INTO booking VALUES(5)')
assert c.execute('SELECT gross FROM invoice').fetchall()==[(45,)]
"#,
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
        );
        assert!(exported.is_empty());
        let result = shell
            .exec("sqlite3 /ledger.db 'INSERT INTO booking VALUES(5); SELECT gross FROM invoice;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "45\n");
    }
}

#[test]
fn external_trigger_rewrites_only_bound_columns_in_each_statement_and_subquery() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let setup = r#"
CREATE TABLE invoice(amount INT);
INSERT INTO invoice VALUES(40);
CREATE TABLE booking(amount INT);
INSERT INTO booking VALUES(0);
CREATE TABLE other(amount INT);
INSERT INTO other VALUES(1);
CREATE TABLE audit(amount INT, note TEXT);
CREATE TRIGGER post AFTER UPDATE OF amount ON booking
WHEN (SELECT amount FROM invoice)>0 AND NEW.amount>OLD.amount
BEGIN
    UPDATE OR REPLACE invoice SET "amount"="amount"+NEW.amount
        WHERE invoice.amount>(SELECT max(amount) FROM other);
    INSERT INTO audit(amount,note) SELECT i.amount,'amount NEW.amount' FROM invoice AS i;
    INSERT INTO invoice(amount) VALUES(NEW.amount);
    DELETE FROM invoice WHERE amount<10;
    UPDATE other SET amount=amount+NEW.amount;
END;
"#;
    let bytes = sqlite(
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
    let result = shell
        .exec("sqlite3 /ledger.db 'ALTER TABLE INVOICE RENAME COLUMN AMOUNT TO gross;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    sqlite(
        r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
c.execute('UPDATE booking SET amount=5')
assert c.execute('SELECT gross FROM invoice').fetchall()==[(45,)]
assert c.execute('SELECT * FROM audit').fetchall()==[(45,'amount NEW.amount')]
assert c.execute('SELECT amount FROM other').fetchall()==[(6,)]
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
fn external_trigger_rename_rolls_back_with_the_table() {
    for transaction in [
        "BEGIN; ALTER TABLE invoice RENAME COLUMN amount TO gross; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME COLUMN amount TO gross; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db 'CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(n INT); CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.n; END; {transaction}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        sqlite(
            r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
c.execute('INSERT INTO booking VALUES(5)')
assert c.execute('SELECT amount FROM invoice').fetchall()==[(45,)]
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
