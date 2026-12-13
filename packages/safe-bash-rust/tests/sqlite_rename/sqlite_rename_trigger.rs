// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_rename_column_preserves_persisted_audit_trigger() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,v INT); CREATE TABLE history(n); INSERT INTO t VALUES(1,3); CREATE TRIGGER ar AFTER UPDATE OF v ON t BEGIN INSERT INTO history VALUES(NEW.v); END;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE t RENAME COLUMN v TO n; UPDATE t SET n=9;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell
        .exec("sqlite3 /db 'SELECT n FROM history; UPDATE t SET n=12; SELECT n FROM history;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "9\n9\n12\n");
}

#[test]
fn sqlite_rename_column_preserves_trigger_conditions_and_unrelated_names() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db <<'SQL'\nCREATE TABLE t(v,v2); CREATE TABLE other(v); CREATE TABLE history(v); INSERT INTO t VALUES(3,7); INSERT INTO other VALUES(1); CREATE TRIGGER ar AFTER UPDATE OF V,v2 ON t WHEN NEW.v>OLD.v BEGIN INSERT INTO history(v) VALUES(OLD.v || ':' || NEW.V || ':' || NEW.v2 || ':NEW.v'); END; CREATE TRIGGER other_ar AFTER UPDATE OF v ON other BEGIN INSERT INTO history(v) VALUES(NEW.v); END;\nSQL").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE T RENAME COLUMN V TO n; UPDATE t SET n=9;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell.exec("sqlite3 /db 'UPDATE t SET n=8; UPDATE t SET n=10; UPDATE other SET v=42; SELECT v FROM history;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stderr, "");
    assert_eq!(stored.stdout, "3:9:7:NEW.v\n8:10:7:NEW.v\n42\n");
}

#[test]
fn sqlite_rename_column_trigger_changes_roll_back() {
    for transaction in [
        "BEGIN; ALTER TABLE t RENAME COLUMN v TO n; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE t RENAME COLUMN v TO n; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(v); CREATE TABLE history(n); INSERT INTO t VALUES(3); CREATE TRIGGER ar AFTER UPDATE OF v ON t BEGIN INSERT INTO history VALUES(NEW.v); END;'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let rolled_back = shell.exec(&format!("sqlite3 /db '{transaction}'")).unwrap();
        assert_eq!(rolled_back.exit_code, 0, "{rolled_back:?}");
        let stored = shell
            .exec("sqlite3 /db 'UPDATE t SET v=9; SELECT n FROM history;'")
            .unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "9\n");
    }
}

#[test]
fn sqlite_rename_column_updates_trigger_on_another_table() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(amount INT); CREATE TABLE history(amount INT); CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.amount; INSERT INTO history(amount) VALUES(NEW.amount); END;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let renamed = shell
        .exec("sqlite3 /db 'ALTER TABLE invoice RENAME COLUMN amount TO gross;'")
        .unwrap();
    assert_eq!(renamed.exit_code, 0, "{renamed:?}");
    let stored = shell.exec("sqlite3 /db 'INSERT INTO booking VALUES(5); SELECT gross FROM invoice; SELECT amount FROM history;'").unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "45\n5\n");
}

#[test]
fn sqlite_renamed_cross_table_triggers_match_independent_sqlite() {
    use safe_bash_rust::{MemoryVfs, ShellOptions};
    use std::sync::Arc;

    for (trigger, fixture, expected) in [
        // INSERT INTO booking VALUES(5);
        // SELECT gross FROM invoice => [(45,)]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.amount; INSERT INTO history(amount) VALUES(NEW.amount); END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-update.db.gz").as_slice(),
            [
                0x15, 0x65, 0x3f, 0x89, 0xb0, 0x30, 0x3d, 0xfc, 0xae, 0xd5, 0xa3, 0x56, 0x31, 0x10,
                0x9f, 0xe5, 0xad, 0x10, 0x65, 0xff, 0x6a, 0xfe, 0xbb, 0xb3, 0x70, 0x8c, 0x00, 0xb3,
                0x24, 0x8e, 0xd2, 0xd1,
            ],
        ),
        // INSERT INTO booking VALUES(5);
        // SELECT gross FROM invoice ORDER BY gross => [(5,), (40,)]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN INSERT INTO invoice(amount) VALUES(NEW.amount); END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-insert.db.gz").as_slice(),
            [
                0x42, 0xf6, 0xd6, 0x80, 0x1f, 0xc1, 0xd0, 0xa9, 0xe2, 0xb7, 0x71, 0xcf, 0x6b, 0x83,
                0x5a, 0xb1, 0x4d, 0x47, 0x9f, 0xfb, 0x1b, 0xe1, 0xcf, 0x75, 0x1a, 0xe4, 0xee, 0x01,
                0x1d, 0x81, 0xe1, 0x24,
            ],
        ),
        // INSERT INTO booking VALUES(40);
        // SELECT count(*) FROM invoice => [(0,)]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN DELETE FROM invoice WHERE amount=NEW.amount; END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-delete.db.gz").as_slice(),
            [
                0x05, 0xd2, 0x74, 0xaa, 0x85, 0x58, 0x49, 0xad, 0x81, 0xff, 0x34, 0xbf, 0x1e, 0xf5,
                0xd5, 0x95, 0xc6, 0xa6, 0x37, 0xd6, 0xd7, 0xe7, 0x53, 0x60, 0x0e, 0x2d, 0x0d, 0x77,
                0x19, 0x1b, 0x58, 0xe4,
            ],
        ),
        // INSERT INTO booking VALUES(5);
        // SELECT amount FROM history => [(45,)]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN INSERT INTO history(amount) SELECT i.amount+NEW.amount FROM invoice AS i; END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-select.db.gz").as_slice(),
            [
                0xc2, 0xf4, 0xf3, 0x8b, 0xce, 0x48, 0xec, 0xd0, 0x51, 0x3c, 0xf4, 0x88, 0x4e, 0x3e,
                0xea, 0x96, 0x5a, 0x25, 0x0b, 0xc5, 0x30, 0x3a, 0x0d, 0x0a, 0xf3, 0x4b, 0xc5, 0x8f,
                0xac, 0x2c, 0x66, 0x08,
            ],
        ),
        // INSERT INTO booking VALUES(5);
        // SELECT amount FROM history => [(5,)]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking WHEN (SELECT amount FROM invoice)>NEW.amount BEGIN INSERT INTO history(amount) VALUES(NEW.amount); END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-when.db.gz").as_slice(),
            [
                0x2d, 0x09, 0x12, 0xb4, 0x27, 0x55, 0x32, 0xb7, 0xe8, 0xc8, 0xd5, 0x15, 0x19, 0x94,
                0x9b, 0x35, 0xf3, 0x22, 0x1a, 0x10, 0xc5, 0xd5, 0x9b, 0x88, 0xfd, 0xbd, 0xe2, 0x22,
                0xac, 0x4d, 0x43, 0x84,
            ],
        ),
        // INSERT INTO booking VALUES(5);
        // SELECT gross FROM invoice => [(45,)]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+(SELECT amount FROM booking LIMIT 1); END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-subquery.db.gz").as_slice(),
            [
                0xa3, 0x28, 0x2d, 0xf9, 0x67, 0xf6, 0x7b, 0xf7, 0x17, 0x09, 0xaf, 0x43, 0x78, 0x15,
                0x37, 0x5d, 0x28, 0xd8, 0xce, 0x8a, 0x9e, 0x8a, 0xbf, 0x9a, 0x56, 0x34, 0x8e, 0x64,
                0xb3, 0xde, 0x14, 0xbb,
            ],
        ),
        // INSERT INTO booking VALUES(5);
        // SELECT gross,(SELECT amount FROM history) FROM invoice => [(45, 'amount')]
        (
            "CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET `amount`=[amount]+NEW.amount /* amount stays in comments */; INSERT INTO history(amount) VALUES('amount'); END;",
            include_bytes!("../fixtures/sqlite-rename/trigger-quotes.db.gz").as_slice(),
            [
                0xde, 0xe5, 0xce, 0x8b, 0x05, 0x56, 0x6d, 0x34, 0x77, 0xcb, 0xcb, 0xfa, 0x6d, 0xd5,
                0x92, 0x0b, 0x0a, 0x2a, 0x44, 0xbb, 0x24, 0xb9, 0x6e, 0xc5, 0x63, 0x77, 0xfa, 0xca,
                0x0d, 0xd7, 0x56, 0x03,
            ],
        ),
    ] {
        let setup = format!(
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(amount INT); CREATE TABLE history(amount); {trigger}"
        );
        // Native and Rust migrations passed integrity_check=[('ok',)],
        // then the recorded trigger actions and query results above.
        let pristine = gzip_decompress(fixture).unwrap();
        let migration = "ALTER TABLE invoice RENAME COLUMN amount TO gross;";
        for imported in [true, false] {
            let fs = Arc::new(MemoryVfs::new());
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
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
                .exec(&format!("sqlite3 /ledger.db '{migration}'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            // Reopening and writing must retain the rewritten trigger definition.
            let result = shell
                .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(n);'")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                sha256_bytes(
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default()
                    ))
                    .unwrap()
                ),
                expected,
                "database bytes recorded after independent SQLite readback: {trigger}, imported={imported}"
            );
        }
    }
}
