use safe_bash_rust::{SafeBashFs, Shell};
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
            .write_all(&fs.read_file("/db").unwrap())
            .unwrap();
        let checked = reader.wait_with_output().unwrap();
        assert!(
            checked.status.success(),
            "{}",
            String::from_utf8_lossy(&checked.stderr)
        );
    }
}
