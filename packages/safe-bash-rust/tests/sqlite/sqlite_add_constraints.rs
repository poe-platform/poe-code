use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
use std::io::Write;
use std::process::{Command, Stdio};

fn inspect(bytes: &[u8], checks: &str) {
    let mut reader = Command::new("python3")
        .args(["-c", &format!("import sqlite3, sys\ndb = sqlite3.connect(':memory:')\ndb.deserialize(sys.stdin.buffer.read())\nassert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]\n{checks}")])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().unwrap();
    reader.stdin.take().unwrap().write_all(bytes).unwrap();
    let result = reader.wait_with_output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn invalid_added_constraints_leave_database_unchanged() {
    for (definition, diagnostic, populated) in [
        ("qty INT NOT NULL", "Cannot add a NOT NULL column", true),
        (
            "qty INT NOT NULL DEFAULT NULL",
            "Cannot add a NOT NULL column",
            true,
        ),
        ("qty INT UNIQUE", "Cannot add a UNIQUE column", true),
        ("qty INT UNIQUE", "Cannot add a UNIQUE column", false),
        (
            "qty INT PRIMARY KEY",
            "Cannot add a PRIMARY KEY column",
            true,
        ),
        (
            "qty INT PRIMARY KEY",
            "Cannot add a PRIMARY KEY column",
            false,
        ),
        (
            "qty INT DEFAULT 0 CHECK(qty > 0)",
            "CHECK constraint failed",
            true,
        ),
        (
            "qty INT DEFAULT 2 CHECK(qty > id)",
            "CHECK constraint failed",
            true,
        ),
        (
            "qty INT REFERENCES parent(id) DEFAULT 1",
            "Cannot add a REFERENCES column",
            true,
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let fixture = Command::new("python3").args(["-c", &format!("import sqlite3, sys\ndb=sqlite3.connect(':memory:')\ndb.executescript('CREATE TABLE parent(id INT PRIMARY KEY); INSERT INTO parent VALUES(1); CREATE TABLE shipment(id INT); {}')\nsys.stdout.buffer.write(db.serialize())", if populated { "INSERT INTO shipment VALUES(1),(2);" } else { "" })]).output().unwrap();
        assert!(fixture.status.success());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &fixture.stdout,
            &Default::default(),
        ))
        .unwrap();
        let before = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("sqlite3 /ledger.db 'PRAGMA foreign_keys=ON; ALTER TABLE shipment ADD COLUMN {definition}; SELECT 99;'")).unwrap();
        assert_eq!(result.exit_code, 1, "{definition}: {result:?}");
        assert!(
            result.stderr.contains(diagnostic),
            "{definition}: {result:?}"
        );
        assert_eq!(result.stdout, "", "{definition}");
        assert!(!result.used_typescript_bridge);
        let after = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap();
        for bytes in [&before, &after] {
            inspect(
                bytes,
                &format!(
                    "assert [r[1] for r in db.execute('PRAGMA table_info(shipment)')] == ['id']\nassert db.execute('SELECT * FROM shipment').fetchall() == {}",
                    if populated { "[(1,),(2,)]" } else { "[]" }
                ),
            );
        }
    }
}

#[test]
fn added_constraints_survive_reopening_and_sqlite_export() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /ledger.db 'CREATE TABLE parent(id INT PRIMARY KEY); INSERT INTO parent VALUES(1); CREATE TABLE shipment(id INT, UNIQUE(id)); CREATE INDEX shipment_id ON shipment(id); INSERT INTO shipment VALUES(1); ALTER TABLE shipment ADD COLUMN qty INT NOT NULL DEFAULT 2 CHECK(qty > 0); ALTER TABLE shipment ADD COLUMN parent_id INT REFERENCES parent(id); SELECT * FROM shipment;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1|2|\n");
    for (sql, diagnostic) in [
        (
            "INSERT INTO shipment VALUES(2,NULL,NULL)",
            "NOT NULL constraint failed",
        ),
        (
            "INSERT INTO shipment VALUES(2,0,NULL)",
            "CHECK constraint failed",
        ),
        (
            "PRAGMA foreign_keys=ON; INSERT INTO shipment VALUES(2,1,99)",
            "FOREIGN KEY constraint failed",
        ),
        (
            "INSERT INTO shipment(id) VALUES(1)",
            "UNIQUE constraint failed",
        ),
    ] {
        let result = shell.exec(&format!("sqlite3 /ledger.db '{sql}'")).unwrap();
        assert_ne!(result.exit_code, 0, "{sql}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{sql}: {result:?}");
    }
    let result = shell.exec("sqlite3 /ledger.db 'INSERT INTO shipment(id,parent_id) VALUES(2,1); SELECT * FROM shipment ORDER BY id;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1|2|\n2|2|1\n");
    inspect(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap(),
        r#"
assert db.execute('SELECT * FROM shipment ORDER BY id').fetchall() == [(1,2,None),(2,2,1)]
assert [(r[1],r[3]) for r in db.execute('PRAGMA table_info(shipment)')] == [('id',0),('qty',1),('parent_id',0)]
assert db.execute('PRAGMA foreign_key_list(shipment)').fetchone()[2:5] == ('parent','parent_id','id')
db.execute('PRAGMA foreign_keys=ON')
for sql in ['INSERT INTO shipment VALUES(3,NULL,NULL)', 'INSERT INTO shipment VALUES(3,0,NULL)', 'INSERT INTO shipment VALUES(3,1,99)', 'INSERT INTO shipment(id) VALUES(1)']:
    try: db.execute(sql)
    except sqlite3.IntegrityError: pass
    else: raise AssertionError(sql)
"#,
    );
}

#[test]
fn empty_table_and_nullable_default_controls() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /ledger.db 'CREATE TABLE shipment(id INT); ALTER TABLE shipment ADD COLUMN qty INT NOT NULL; INSERT INTO shipment VALUES(1,2); ALTER TABLE shipment ADD COLUMN optional INT DEFAULT 7; SELECT * FROM shipment;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1|2|7\n");
    let result = shell
        .exec("sqlite3 /ledger.db 'INSERT INTO shipment(id) VALUES(2);'")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("NOT NULL constraint failed"));
    inspect(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap(),
        "assert db.execute('SELECT * FROM shipment').fetchall() == [(1,2,7)]\nassert db.execute('PRAGMA table_info(shipment)').fetchall()[1][3] == 1",
    );
}

#[test]
fn failed_add_column_rolls_back_open_transactions() {
    for begin in ["BEGIN", "SAVEPOINT migration"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /ledger.db 'CREATE TABLE shipment(id INT); INSERT INTO shipment VALUES(1);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /ledger.db '{begin}; UPDATE shipment SET id=2; ALTER TABLE shipment ADD qty INT NOT NULL; COMMIT;'")).unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("Cannot add a NOT NULL column"));
        inspect(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
            "assert db.execute('SELECT * FROM shipment').fetchall() == [(1,)]",
        );
    }
}

#[test]
fn added_constraints_preserve_quoted_text_table_schema() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE \"shipment\"(\"id\" TEXT); INSERT INTO shipment VALUES('one'); ALTER TABLE shipment ADD COLUMN \"required quantity\" INT DEFAULT 2 NOT NULL;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("sqlite3 /ledger.db <<'SQL'\nINSERT INTO shipment VALUES('two',NULL);\nSQL")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("NOT NULL constraint failed"));
    inspect(
        &run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &Default::default(),
        ))
        .unwrap(),
        "assert db.execute('SELECT * FROM shipment').fetchall() == [('one',2)]\nassert db.execute('PRAGMA table_info(shipment)').fetchall()[1][3] == 1",
    );
}

#[test]
fn references_default_and_check_controls() {
    for (pragma, rows) in [("ON", ""), ("OFF", "INSERT INTO shipment VALUES(1);")] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db 'PRAGMA foreign_keys={pragma}; CREATE TABLE parent(id INT PRIMARY KEY); INSERT INTO parent VALUES(1); CREATE TABLE shipment(id INT); {rows} ALTER TABLE shipment ADD COLUMN parent_id INT DEFAULT 1 REFERENCES parent(id); ALTER TABLE shipment ADD COLUMN qty INT CHECK(qty>0); INSERT INTO shipment(id) VALUES(2);'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        inspect(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap(),
            "assert db.execute('SELECT parent_id,qty FROM shipment WHERE id=2').fetchall() == [(1,None)]\nassert db.execute('PRAGMA foreign_key_list(shipment)').fetchone()[2:5] == ('parent','parent_id','id')",
        );
    }
}
