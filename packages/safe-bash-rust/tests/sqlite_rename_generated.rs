use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_reads_imported_database_after_generated_source_rename() {
    for expression in ["net*2", "NET*2", "\"net\"*2", "`net`*2", "[net]*2"] {
        let fixture = Command::new("python3").args(["-c", "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.executescript(sys.argv[1]); sys.stdout.buffer.write(db.serialize())"]).arg(format!("CREATE TABLE sale(net INT, total INT AS({expression}) STORED); INSERT INTO sale(net) VALUES(7);")).output().unwrap();
        assert!(
            fixture.status.success(),
            "{}",
            String::from_utf8_lossy(&fixture.stderr)
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &fixture.stdout,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 /ledger.db 'ALTER TABLE sale RENAME COLUMN net TO amount;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        let mut reader = Command::new("python3").args(["-c", "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.deserialize(sys.stdin.buffer.read()); assert db.execute('PRAGMA integrity_check').fetchall()==[('ok',)]; assert db.execute('SELECT amount,total FROM sale').fetchall()==[(7,14)]"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        reader
            .stdin
            .take()
            .unwrap()
            .write_all(
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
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
}

#[test]
fn renamed_generated_source_persists_and_recomputes() {
    for expression in ["net*2", "NET*2", "\"net\"*2", "`net`*2"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!(
            "sqlite3 /ledger.db <<'SQL'\nCREATE TABLE sale(net INT, total INT AS({expression}) STORED); INSERT INTO sale(net) VALUES(7); ALTER TABLE sale RENAME COLUMN net TO amount;\nSQL"
        )).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let schema = shell
            .exec("sqlite3 /ledger.db \"SELECT sql FROM sqlite_schema WHERE name='sale'\"")
            .unwrap();
        assert!(schema.stdout.contains("amount"), "{schema:?}");
        assert!(
            !schema.stdout.to_ascii_lowercase().contains("net"),
            "{schema:?}"
        );
        for (sql, expected) in [
            ("SELECT amount,total FROM sale", "7|14\n"),
            (
                "UPDATE sale SET amount=8; SELECT amount,total FROM sale",
                "8|16\n",
            ),
            (
                "INSERT INTO sale(amount) VALUES(9); SELECT amount,total FROM sale ORDER BY amount",
                "8|16\n9|18\n",
            ),
        ] {
            let result = shell.exec(&format!("sqlite3 /ledger.db '{sql}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, expected, "{expression}");
        }
    }
}

#[test]
fn renamed_generated_column_preserves_expression_and_dependents() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE t(net INT, total INT AS(net*2) STORED, extra INT AS(total+1) STORED); INSERT INTO t(net) VALUES(7); ALTER TABLE t RENAME COLUMN total TO subtotal;' && sqlite3 /db 'UPDATE t SET net=8; SELECT * FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "8|16|17\n");
}
