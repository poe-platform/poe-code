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
fn renamed_indexed_table_or_column_remains_readable_by_independent_sqlite() {
    for (setup, migration, query) in [
        (
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX by_amount ON invoice(amount);",
            "ALTER TABLE invoice RENAME TO bill;",
            "SELECT amount FROM bill INDEXED BY by_amount WHERE amount=40",
        ),
        (
            "CREATE TABLE invoice(invoice INT, label TEXT); INSERT INTO invoice VALUES(40,'invoice'); CREATE UNIQUE INDEX invoice_idx ON invoice(invoice DESC) WHERE label='invoice'; CREATE TABLE history(amount); CREATE TRIGGER invoice_log AFTER UPDATE ON invoice BEGIN INSERT INTO history VALUES(NEW.invoice); END;",
            "ALTER TABLE INVOICE RENAME TO bill; UPDATE bill SET invoice=41;",
            "SELECT invoice,label,(SELECT amount FROM history) FROM bill INDEXED BY invoice_idx WHERE label='invoice'",
        ),
        (
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX by_amount ON invoice(amount);",
            "ALTER TABLE invoice RENAME COLUMN amount TO gross;",
            "SELECT gross FROM invoice INDEXED BY by_amount WHERE gross=40",
        ),
        (
            "CREATE TABLE amount(amount INT, amount_extra INT, label TEXT); INSERT INTO amount VALUES(40,2,'amount'),(10,1,'other'); CREATE INDEX by_amount ON amount(AMOUNT DESC,amount_extra) WHERE amount>20 AND label='amount';",
            "ALTER TABLE amount RENAME COLUMN amount TO gross;",
            "SELECT gross,amount_extra,label FROM amount INDEXED BY by_amount WHERE gross>20 AND label='amount' ORDER BY gross DESC,amount_extra",
        ),
        (
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX amount ON invoice(amount);",
            "ALTER TABLE invoice RENAME COLUMN amount TO gross;",
            "SELECT gross FROM invoice INDEXED BY amount WHERE gross=40",
        ),
        (
            "CREATE TABLE invoice(abs INT); INSERT INTO invoice VALUES(-40),(10); CREATE INDEX by_amount ON invoice(abs(`abs`),`abs` DESC);",
            "ALTER TABLE invoice RENAME COLUMN abs TO gross;",
            "SELECT gross FROM invoice INDEXED BY by_amount WHERE abs(gross)=40",
        ),
    ] {
        let pristine = python(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            setup.as_bytes(),
        );
        let inspect = format!(
            "assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nprint(c.execute({query:?}).fetchall())\nprint(c.execute(\"SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name\").fetchall())"
        );
        let expected = python(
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
            assert_eq!(
                python(
                    &format!(
                        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\n{inspect}"
                    ),
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default()
                    ))
                    .unwrap(),
                ),
                expected,
                "{setup} imported={imported}"
            );
            // A later writer must also rebuild the index using the renamed column.
            let result = shell
                .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT);'")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                python(
                    &format!(
                        "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\n{inspect}"
                    ),
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default()
                    ))
                    .unwrap(),
                ),
                expected,
            );
        }
    }
}

#[test]
fn renamed_unique_index_enforces_new_column_before_and_after_reopening() {
    for separate_call in [false, true] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /ledger.db 'CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE UNIQUE INDEX by_amount ON invoice(amount);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let rename = "ALTER TABLE invoice RENAME COLUMN amount TO gross;";
        if separate_call {
            let result = shell
                .exec(&format!("sqlite3 /ledger.db '{rename}'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
        }
        let result = shell.exec(&format!(
            "sqlite3 /ledger.db '{} INSERT INTO invoice VALUES(50); INSERT INTO invoice VALUES(40);'",
            if separate_call { "" } else { rename },
        )).unwrap();
        assert_eq!(result.exit_code, 19, "{result:?}");
        assert!(
            result
                .stderr
                .contains("UNIQUE constraint failed: invoice.gross"),
            "{result:?}"
        );
        python(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nassert c.execute('SELECT gross FROM invoice INDEXED BY by_amount ORDER BY gross').fetchall()==[(40,),(50,)]",
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
        );
    }
}

#[test]
fn table_rename_keeps_trigger_and_unique_index_after_reopening_and_rollback() {
    for migration in [
        "ALTER TABLE invoice RENAME TO bill;",
        "BEGIN; ALTER TABLE invoice RENAME TO discarded; ROLLBACK; ALTER TABLE invoice RENAME TO bill;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME TO discarded; ROLLBACK TO s; RELEASE s; ALTER TABLE invoice RENAME TO bill;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /ledger.db 'CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE UNIQUE INDEX by_amount ON invoice(amount); CREATE TABLE history(amount); CREATE TRIGGER invoice_log AFTER INSERT ON invoice BEGIN INSERT INTO history VALUES(NEW.amount); END;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let renamed = shell
            .exec(&format!(
                "sqlite3 /ledger.db '{migration} INSERT INTO bill VALUES(41);'"
            ))
            .unwrap();
        assert_eq!(renamed.exit_code, 0, "{renamed:?}");
        let reopened = shell.exec("sqlite3 /ledger.db 'INSERT INTO bill VALUES(42); SELECT amount FROM history ORDER BY amount; INSERT INTO bill VALUES(40);'").unwrap();
        assert_eq!(reopened.stdout, "41\n42\n", "{reopened:?}");
        assert_eq!(reopened.exit_code, 19, "{reopened:?}");
        python(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nc.execute('INSERT INTO bill VALUES(43)')\nassert c.execute('SELECT amount FROM history ORDER BY amount').fetchall()==[(41,),(42,),(43,)]",
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
        );
    }
}
