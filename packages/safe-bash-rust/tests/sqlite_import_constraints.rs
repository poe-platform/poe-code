use safe_bash_rust::{SafeBashFs, Shell};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn sqlite_import_enforces_constraints_and_preserves_later_valid_rows() {
    for (schema, input) in [
        (
            "CREATE TABLE postings(code TEXT UNIQUE, amount INT);",
            "A,900\nB,50\n",
        ),
        (
            "CREATE TABLE postings(code TEXT, amount INT); CREATE UNIQUE INDEX codes ON postings(code);",
            "A,900\nB,50\n",
        ),
        (
            "CREATE TABLE postings(code TEXT, amount INT CHECK(amount < 100));",
            "BAD,900\nB,50\n",
        ),
        (
            "CREATE TABLE postings(code TEXT, amount INT) STRICT;",
            "BAD,nope\nB,50\n",
        ),
        (
            "CREATE TABLE parent(code TEXT PRIMARY KEY); INSERT INTO parent VALUES('A'),('B'); CREATE TABLE postings(code TEXT REFERENCES parent(code), amount INT);",
            "BAD,900\nB,50\n",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let fixture = Command::new("python3")
            .args([
                "-c",
                "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.executescript(sys.argv[1]); db.execute(\"INSERT INTO postings VALUES('A',25)\"); db.commit(); sys.stdout.buffer.write(db.serialize())",
                schema,
            ])
            .output()
            .unwrap();
        assert!(fixture.status.success(), "{fixture:?}");
        fs.write_file("/ledger.db", &fixture.stdout).unwrap();
        fs.write_file("/entries.csv", input.as_bytes()).unwrap();
        let result = shell.exec("sqlite3 /ledger.db <<'SQL'\nPRAGMA foreign_keys=ON;\n.import --csv /entries.csv postings\nSELECT code,amount FROM postings NOT INDEXED ORDER BY rowid;\nSQL").unwrap();
        assert_eq!(result.exit_code, 0, "{schema}: {result:?}");
        assert_eq!(result.stdout, "A|25\nB|50\n", "{schema}");
        assert!(!result.used_typescript_bridge);
        let mut reader = Command::new("python3").args(["-c", "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.deserialize(sys.stdin.buffer.read()); assert db.execute('SELECT code,amount FROM postings NOT INDEXED ORDER BY rowid').fetchall() == [('A',25),('B',50)]; assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]"]).stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        reader
            .stdin
            .take()
            .unwrap()
            .write_all(&fs.read_file("/ledger.db").unwrap())
            .unwrap();
        let checked = reader.wait_with_output().unwrap();
        assert!(
            checked.status.success(),
            "{schema}: {}",
            String::from_utf8_lossy(&checked.stderr)
        );
    }
}

#[test]
fn sqlite_import_preserves_text_and_applies_column_conflict_policy() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /ledger.db \"CREATE TABLE postings(code TEXT UNIQUE ON CONFLICT IGNORE, amount TEXT); INSERT INTO postings VALUES('A','old');\"").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    fs.write_file(
        "/entries.csv",
        b"A,001\nB,\"line one\nline two's\"\nC,NULL\nD,001\n",
    )
    .unwrap();
    let result = shell
        .exec("sqlite3 /ledger.db '.import --csv /entries.csv postings'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("sqlite3 /ledger.db 'SELECT code,typeof(amount),hex(amount) FROM postings ORDER BY code; PRAGMA integrity_check;'").unwrap();
    assert_eq!(
        result.stdout,
        "A|text|6F6C64\nB|text|6C696E65206F6E650A6C696E652074776F2773\nC|text|4E554C4C\nD|text|303031\nok\n"
    );
}
