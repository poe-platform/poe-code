use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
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
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &fixture.stdout,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/entries.csv",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 /ledger.db <<'SQL'\nPRAGMA foreign_keys=ON;\n.import --csv /entries.csv postings\nSELECT code,amount FROM postings NOT INDEXED ORDER BY rowid;\nSQL").unwrap();
        assert_eq!(result.exit_code, 0, "{schema}: {result:?}");
        assert_eq!(result.stdout, "A|25\nB|50\n", "{schema}");
        assert!(!result.used_typescript_bridge);
        let mut reader = Command::new("python3").args(["-c", "import sqlite3,sys; db=sqlite3.connect(':memory:'); db.deserialize(sys.stdin.buffer.read()); assert db.execute('SELECT code,amount FROM postings NOT INDEXED ORDER BY rowid').fetchall() == [('A',25),('B',50)]; assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]"]).stdin(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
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
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/entries.csv",
        b"A,001\nB,\"line one\nline two's\"\nC,NULL\nD,001\n",
        &Default::default(),
    ))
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

fn check_import(schema: &str, input: &str, pragmas: &str, expected: &str, error: &str) {
    let fixture = Command::new("python3")
        .args([
            "-c",
            "import sqlite3,sys\nc=sqlite3.connect(':memory:')\nc.executescript(sys.argv[1])\nsys.stdout.buffer.write(c.serialize())",
            schema,
        ])
        .output()
        .unwrap();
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
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/entries.csv",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let imported = shell
        .exec(&format!(
            "sqlite3 /ledger.db <<'SQL'\n{pragmas}\n.import --csv /entries.csv postings\nSQL"
        ))
        .unwrap();
    assert!(!imported.used_typescript_bridge);
    assert_eq!(imported.exit_code, 0, "{imported:?}");
    assert_eq!(imported.stdout, "");

    // Reopen the persisted bytes with an independent SQLite implementation.
    let mut reader = Command::new("python3")
        .args([
            "-c",
            r#"
import ast, sqlite3, sys
c=sqlite3.connect(':memory:')
c.deserialize(sys.stdin.buffer.read())
rows=c.execute('SELECT * FROM postings NOT INDEXED ORDER BY rowid').fetchall()
assert rows == ast.literal_eval(sys.argv[1]), rows
assert c.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
assert c.execute('PRAGMA foreign_key_check').fetchall() == []
"#,
            expected,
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
    if error.is_empty() {
        assert_eq!(imported.stderr, "");
    } else {
        assert!(imported.stderr.contains(error), "{imported:?}");
    }
}

#[test]
fn sqlite_import_rejects_unique_conflicts_and_continues() {
    for schema in [
        "CREATE TABLE postings(code TEXT UNIQUE,amount INT); INSERT INTO postings VALUES('A',25);",
        "CREATE TABLE postings(code TEXT,amount INT); CREATE UNIQUE INDEX code_idx ON postings(code); INSERT INTO postings VALUES('A',25);",
    ] {
        check_import(
            schema,
            "A,900\nB,50\n",
            "",
            "[('A',25),('B',50)]",
            "UNIQUE constraint failed",
        );
    }
}

#[test]
fn sqlite_import_checks_rows_and_continues() {
    check_import(
        "CREATE TABLE postings(code TEXT,amount INT CHECK(amount>0));",
        "A,-1\nB,50\n",
        "",
        "[('B',50)]",
        "CHECK constraint failed",
    );
    check_import(
        "CREATE TABLE parent(code TEXT PRIMARY KEY); INSERT INTO parent VALUES('B'); CREATE TABLE postings(code TEXT REFERENCES parent(code),amount INT);",
        "A,900\nB,50\n",
        "PRAGMA foreign_keys=ON;",
        "[('B',50)]",
        "FOREIGN KEY constraint failed",
    );
    check_import(
        "CREATE TABLE postings(code TEXT,amount INT) STRICT;",
        "A,invalid\nB,50\n",
        "",
        "[('B',50)]",
        "cannot store TEXT value",
    );
    check_import(
        "CREATE TABLE postings(code TEXT,amount INT NOT NULL);",
        "A\nB,50\n",
        "",
        "[('B',50)]",
        "NOT NULL constraint failed",
    );
}

#[test]
fn sqlite_import_uses_schema_conflict_actions() {
    check_import(
        "CREATE TABLE postings(code TEXT UNIQUE ON CONFLICT IGNORE,amount INT); INSERT INTO postings VALUES('A',25);",
        "A,900\nB,50\n",
        "",
        "[('A',25),('B',50)]",
        "",
    );
}

#[test]
fn sqlite_import_preserves_text_and_applies_storage_affinity() {
    check_import(
        "CREATE TABLE postings(code TEXT,amount INT,note);",
        "001,50,2\n\"a'\n\tb\",3,NULL\n",
        "",
        "[('001',50,'2'),(\"a'\\n\\tb\",3,'NULL')]",
        "",
    );
    check_import(
        "CREATE TABLE postings(code TEXT UNIQUE,amount INT); INSERT INTO postings VALUES('A',25);",
        "B,50\n",
        "",
        "[('A',25),('B',50)]",
        "",
    );
}

#[test]
fn sqlite_import_keeps_trigger_effects_only_for_accepted_rows() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/entries.csv",
        b"A,900\nrejected,7\nB,50\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 :memory: <<'SQL'\nCREATE TABLE postings(code TEXT UNIQUE,amount INT);\nCREATE TABLE audit(code TEXT);\nINSERT INTO postings VALUES('A',25);\nCREATE TRIGGER before_posting BEFORE INSERT ON postings BEGIN INSERT INTO audit VALUES(NEW.code); END;\nCREATE TRIGGER after_posting AFTER INSERT ON postings WHEN NEW.code='rejected' BEGIN SELECT RAISE(ABORT,'rejected payment'); END;\n.import --csv /entries.csv postings\nSELECT code,amount FROM postings ORDER BY rowid;\nSELECT code FROM audit;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A|25\nB|50\nB\n");
    assert!(
        result.stderr.contains("UNIQUE constraint failed"),
        "{result:?}"
    );
    assert!(result.stderr.contains("rejected payment"), "{result:?}");
}

#[test]
fn sqlite_import_pads_missing_fields_with_null_without_column_defaults() {
    check_import(
        "CREATE TABLE postings(code TEXT,amount INT DEFAULT 25);",
        "A\nB,50\n",
        "",
        "[('A',None),('B',50)]",
        "",
    );
}
