use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn drop_key_columns_preserves_persisted_rows_and_schema() {
    for (definition, column, kind) in [
        ("id INTEGER PRIMARY KEY, code TEXT", "id", "PRIMARY KEY"),
        ("id INTEGER, code TEXT PRIMARY KEY", "code", "PRIMARY KEY"),
        (
            "id INTEGER, code TEXT, PRIMARY KEY(id, code)",
            "id",
            "PRIMARY KEY",
        ),
        (
            "id INTEGER, code TEXT, CONSTRAINT pk PRIMARY KEY(id, code)",
            "code",
            "PRIMARY KEY",
        ),
        ("id INTEGER, code TEXT UNIQUE", "code", "UNIQUE"),
        ("id INTEGER, code TEXT, UNIQUE(id, code)", "id", "UNIQUE"),
        (
            "id INTEGER, code TEXT, CONSTRAINT uq UNIQUE(id, code)",
            "code",
            "UNIQUE",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec(&format!(
                "sqlite3 /db \"CREATE TABLE t({definition}); INSERT INTO t VALUES(3,'one');\""
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{definition}: {setup:?}");
        let schema = shell.exec("sqlite3 /db .schema").unwrap();
        let column = column.to_ascii_uppercase();
        let result = shell
            .exec(&format!(
                "sqlite3 /db 'ALTER TABLE t DROP COLUMN {column};'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{definition}: {result:?}");
        assert_eq!(
            result.stderr,
            format!("Error: in prepare, cannot drop {kind} column: \"{column}\"\n")
        );
        let stored = shell.exec("sqlite3 /db 'SELECT * FROM t;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "3|one\n", "{definition}");
        assert_eq!(
            shell.exec("sqlite3 /db .schema").unwrap().stdout,
            schema.stdout,
            "{definition}"
        );
    }
}

#[test]
fn drop_ordinary_column_still_persists_remaining_values() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db \"CREATE TABLE t(id INTEGER, code TEXT); INSERT INTO t VALUES(3,'one'); ALTER TABLE t DROP COLUMN code;\"").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let stored = shell.exec("sqlite3 /db 'SELECT * FROM t;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "3\n");
}

#[test]
fn drop_last_column_preserves_readable_database() {
    for (setup, drop) in [
        (
            "CREATE TABLE t(amount INTEGER); INSERT INTO t VALUES(990);",
            "ALTER TABLE t DROP COLUMN amount;",
        ),
        (
            "CREATE TABLE t(amount INTEGER, extra TEXT); INSERT INTO t VALUES(990, NULL); ALTER TABLE t DROP COLUMN extra;",
            "ALTER TABLE t DROP \"AMOUNT\";",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db '{setup}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let schema = shell.exec("sqlite3 /db .schema").unwrap();
        let result = shell
            .exec(&format!(
                "sqlite3 /db '{drop}'\nprintf \"write=%s\\n\" \"$?\"\nsqlite3 /db 'SELECT * FROM t;'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "write=1\n990\n", "{result:?}");
        let column = if drop.contains("AMOUNT") {
            "AMOUNT"
        } else {
            "amount"
        };
        assert_eq!(
            result.stderr,
            format!("Error: in prepare, cannot drop column \"{column}\": no other columns exist\n")
        );
        assert_eq!(
            shell.exec("sqlite3 /db .schema").unwrap().stdout,
            schema.stdout
        );

        let mut reader = Command::new("python3")
            .args([
                "-c",
                r#"
import sqlite3, sys
db = sqlite3.connect(':memory:')
db.deserialize(sys.stdin.buffer.read())
assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
assert db.execute('SELECT amount FROM t').fetchall() == [(990,)]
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
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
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

fn python_sqlite(script: &str, input: &[u8]) -> Vec<u8> {
    let mut child = Command::new("python3")
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    result.stdout
}

#[test]
fn drop_indexed_column_preserves_imported_database() {
    for index in [
        "CREATE INDEX by_amount ON invoice(amount)",
        "CREATE UNIQUE INDEX by_amount ON invoice(id, amount DESC)",
        "CREATE INDEX by_amount ON invoice(abs(\"AMOUNT\"))",
        "CREATE INDEX by_amount ON invoice(id) WHERE [amount] > 0",
    ] {
        let pristine = python_sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.stdin.read())\nsys.stdout.buffer.write(c.serialize())",
            format!("CREATE TABLE invoice(id INT,amount INT); INSERT INTO invoice VALUES(1,40); {index};").as_bytes(),
        );
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &pristine,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 /ledger.db 'ALTER TABLE invoice DROP COLUMN amount;'")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{index}: {result:?}");
        assert!(result.stderr.contains("by_amount"), "{result:?}");
        let check = r#"
import sqlite3,sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
assert c.execute('SELECT amount FROM invoice WHERE id=1').fetchall()==[(40,)]
print(c.execute("SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='invoice' ORDER BY name").fetchall())
"#;
        assert_eq!(
            python_sqlite(
                check,
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default()
                ))
                .unwrap()
            ),
            python_sqlite(check, &pristine)
        );
        python_sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\ntry:\n c.execute('ALTER TABLE invoice DROP COLUMN amount')\nexcept sqlite3.OperationalError:\n pass\nelse:\n raise AssertionError('SQLite accepted indexed column drop')",
            &pristine,
        );
    }
}

#[test]
fn drop_column_allows_unrelated_and_removed_indexes() {
    for (column, index) in [
        ("amount", "CREATE INDEX amount ON invoice(id)"),
        (
            "amount",
            "CREATE INDEX by_id ON invoice(id) WHERE 'amount' <> ''",
        ),
        (
            "amount",
            "CREATE INDEX by_amount ON invoice(amount); DROP INDEX by_amount",
        ),
        ("abs", "CREATE INDEX by_id ON invoice(abs(id))"),
        ("nocase", "CREATE INDEX by_id ON invoice(id COLLATE nocase)"),
        (
            "integer",
            "CREATE INDEX by_id ON invoice(CAST(id AS integer))",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE invoice(id INT,{column} INT); INSERT INTO invoice VALUES(1,40); {index}; ALTER TABLE invoice DROP COLUMN {column};\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{index}: {result:?}");
        python_sqlite(
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.deserialize(sys.stdin.buffer.read())\nassert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]\nassert c.execute('SELECT * FROM invoice').fetchall()==[(1,)]",
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
        );
    }
}
