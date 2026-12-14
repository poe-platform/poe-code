use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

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
        let fixture: &[u8] = if populated {
            include_bytes!("../fixtures/sqlite-add-constraints-populated.db")
        } else {
            include_bytes!("../fixtures/sqlite-add-constraints-empty.db")
        };
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            fixture,
            &Default::default(),
        ))
        .unwrap();
        let before = shell
            .exec("sqlite3 /ledger.db 'PRAGMA table_info(shipment); SELECT id FROM shipment ORDER BY id;'")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        assert_eq!(
            before.stdout,
            if populated {
                "0|id|INT|0||0\n1\n2\n"
            } else {
                "0|id|INT|0||0\n"
            },
        );
        let result = shell.exec(&format!("sqlite3 /ledger.db 'PRAGMA foreign_keys=ON; ALTER TABLE shipment ADD COLUMN {definition}; SELECT 99;'")).unwrap();
        assert_eq!(result.exit_code, 1, "{definition}: {result:?}");
        assert!(
            result.stderr.contains(diagnostic),
            "{definition}: {result:?}"
        );
        assert_eq!(result.stdout, "", "{definition}");
        assert!(!result.used_typescript_bridge);
        let after = shell
            .exec("sqlite3 /ledger.db 'PRAGMA table_info(shipment); SELECT id FROM shipment ORDER BY id;'")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{definition}");
    }
}

#[test]
fn added_constraints_survive_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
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
    let reopened = shell.exec("sqlite3 /ledger.db \"SELECT id,qty,quote(parent_id) FROM shipment ORDER BY id; PRAGMA table_info(shipment); SELECT sql FROM sqlite_master WHERE name='shipment';\"").unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(
        reopened.stdout,
        "1|2|NULL\n2|2|1\n0|id|INT|0||0\n1|qty|INT|1|2|0\n2|parent_id|INT|0||0\nCREATE TABLE shipment(id INT,  qty INT NOT NULL DEFAULT 2 CHECK(qty > 0), parent_id INT REFERENCES parent(id),   UNIQUE(id))\n"
    );
}

#[test]
fn empty_table_and_nullable_default_controls() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /ledger.db 'CREATE TABLE shipment(id INT); ALTER TABLE shipment ADD COLUMN qty INT NOT NULL; INSERT INTO shipment VALUES(1,2); ALTER TABLE shipment ADD COLUMN optional INT DEFAULT 7; SELECT * FROM shipment;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1|2|7\n");
    let result = shell
        .exec("sqlite3 /ledger.db 'INSERT INTO shipment(id) VALUES(2);'")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("NOT NULL constraint failed"));
    let reopened = shell
        .exec("sqlite3 /ledger.db 'SELECT * FROM shipment; PRAGMA table_info(shipment);'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(
        reopened.stdout,
        "1|2|7\n0|id|INT|0||0\n1|qty|INT|1||0\n2|optional|INT|0|7|0\n"
    );
}

#[test]
fn failed_add_column_rolls_back_open_transactions() {
    for begin in ["BEGIN", "SAVEPOINT migration"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /ledger.db 'CREATE TABLE shipment(id INT); INSERT INTO shipment VALUES(1);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /ledger.db '{begin}; UPDATE shipment SET id=2; ALTER TABLE shipment ADD qty INT NOT NULL; COMMIT;'")).unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("Cannot add a NOT NULL column"));
        let reopened = shell
            .exec("sqlite3 /ledger.db 'SELECT * FROM shipment;'")
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stdout, "1\n", "{begin}");
    }
}

#[test]
fn added_constraints_preserve_quoted_text_table_schema() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE \"shipment\"(\"id\" TEXT); INSERT INTO shipment VALUES('one'); ALTER TABLE shipment ADD COLUMN \"required quantity\" INT DEFAULT 2 NOT NULL;\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("sqlite3 /ledger.db <<'SQL'\nINSERT INTO shipment VALUES('two',NULL);\nSQL")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("NOT NULL constraint failed"));
    let reopened = shell
        .exec("sqlite3 /ledger.db 'SELECT typeof(id),id,\"required quantity\" FROM shipment; PRAGMA table_info(shipment);'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(
        reopened.stdout,
        "text|one|2\n0|id|TEXT|0||0\n1|required quantity|INT|1|2|0\n"
    );
}

#[test]
fn references_default_and_check_controls() {
    for (pragma, rows) in [("ON", ""), ("OFF", "INSERT INTO shipment VALUES(1);")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db 'PRAGMA foreign_keys={pragma}; CREATE TABLE parent(id INT PRIMARY KEY); INSERT INTO parent VALUES(1); CREATE TABLE shipment(id INT); {rows} ALTER TABLE shipment ADD COLUMN parent_id INT DEFAULT 1 REFERENCES parent(id); ALTER TABLE shipment ADD COLUMN qty INT CHECK(qty>0); INSERT INTO shipment(id) VALUES(2);'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let reopened = shell.exec("sqlite3 /ledger.db \"SELECT parent_id,quote(qty) FROM shipment WHERE id=2; SELECT sql FROM sqlite_master WHERE name='shipment';\"").unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(
            reopened.stdout,
            "1|NULL\nCREATE TABLE shipment(id INT,  parent_id INT DEFAULT 1 REFERENCES parent(id), qty INT CHECK(qty>0))\n",
            "{pragma}"
        );
    }
}
