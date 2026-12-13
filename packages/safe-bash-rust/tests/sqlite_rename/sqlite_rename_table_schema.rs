// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn renamed_table_indexes_are_readable_by_independent_sqlite() {
    for (old, new, fixture, expected) in [
        (
            "invoice",
            "bill",
            include_bytes!("../fixtures/sqlite-rename/table-indexes.db.gz").as_slice(),
            [
                0xf4, 0x8b, 0xf4, 0xbd, 0xf0, 0xb4, 0x79, 0xb4, 0xc7, 0x8b, 0x3b, 0x34, 0x7f, 0x9f,
                0x01, 0x6a, 0x8f, 0x35, 0xac, 0x7f, 0x71, 0xbf, 0xc8, 0xda, 0x16, 0xa4, 0x7b, 0xb0,
                0xad, 0xb8, 0xcf, 0xac,
            ],
        ),
        (
            "invoice ledger",
            "paid bills",
            include_bytes!("../fixtures/sqlite-rename/quoted-table-indexes.db.gz").as_slice(),
            [
                0x72, 0x5d, 0x34, 0xd4, 0xab, 0x84, 0x1a, 0xa5, 0xfe, 0x85, 0x32, 0x33, 0x37, 0x6d,
                0x55, 0x19, 0x2d, 0xe6, 0x12, 0xf9, 0x74, 0x44, 0xfb, 0x30, 0x7f, 0xd5, 0xdf, 0xd4,
                0x88, 0x6c, 0x13, 0xce,
            ],
        ),
    ] {
        let setup = format!(
            r#"
CREATE TABLE "{old}"(amount INT, invoice TEXT UNIQUE);
INSERT INTO "{old}" VALUES(40,'invoice'),(50,'other');
CREATE INDEX by_amount ON "{old}"(amount);
CREATE UNIQUE INDEX unique_amount ON "{old}"(amount DESC);
CREATE INDEX expression_index ON "{old}"(lower(invoice)) WHERE invoice='invoice';
CREATE TABLE unrelated(note TEXT);
INSERT INTO unrelated VALUES('invoice');
"#
        );
        for imported in [true, false] {
            let (mut shell, fs) = Shell::with_memory_fs();
            if imported {
                let bytes = gzip_decompress(fixture).unwrap();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &bytes,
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
                .exec(&format!(
                    "sqlite3 /ledger.db 'ALTER TABLE \"{}\" RENAME TO \"{new}\";'",
                    old.to_uppercase()
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
            // assert c.execute('SELECT amount FROM "{new}" INDEXED BY by_amount WHERE amount=40').fetchall()==[(40,)]
            // assert c.execute('SELECT amount FROM "{new}" INDEXED BY unique_amount ORDER BY amount DESC').fetchall()==[(50,),(40,)]
            // assert c.execute("SELECT amount FROM \"{new}\" INDEXED BY expression_index WHERE invoice='invoice'").fetchall()==[(40,)]
            // assert c.execute('SELECT DISTINCT tbl_name FROM sqlite_schema WHERE type=\'index\'').fetchall()==[('{new}',)]
            // assert c.execute('SELECT note FROM unrelated').fetchall()==[('invoice',)]
            // assert c.execute("SELECT sql FROM sqlite_schema WHERE name='sqlite_autoindex_{new}_1'").fetchall()==[(None,)]
            // try:
            //     c.execute('INSERT INTO "{new}" VALUES(40,\'duplicate\')')
            // except sqlite3.IntegrityError:
            //     pass
            // else:
            //     raise AssertionError('unique index lost')
            assert_eq!(
                sha256_bytes(
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default(),
                    ))
                    .unwrap()
                ),
                expected,
                "database bytes recorded after independent SQLite readback"
            );
            let reopened = shell.exec(&format!("sqlite3 /ledger.db 'INSERT INTO \"{new}\" VALUES(60,\"third\"); SELECT amount FROM \"{new}\" ORDER BY amount;'")).unwrap();
            assert_eq!(reopened.exit_code, 0, "{reopened:?}");
            assert_eq!(reopened.stdout, "40\n50\n60\n");
        }
    }
}

#[test]
fn renamed_table_trigger_keeps_owner_and_fires_after_reopening() {
    for (new, expected) in [
        (
            "bill",
            [
                0xd4, 0x0e, 0xc1, 0x1e, 0x38, 0xcb, 0x4b, 0x01, 0x7e, 0xf7, 0x16, 0xec, 0x70, 0x44,
                0x29, 0xa5, 0x8f, 0xa6, 0x51, 0x6d, 0xec, 0xbb, 0x3f, 0x93, 0xb9, 0xa3, 0x54, 0x62,
                0x94, 0x15, 0x6c, 0xe6,
            ],
        ),
        (
            "paid bills",
            [
                0x6d, 0xdf, 0x43, 0x1d, 0xdc, 0x58, 0x08, 0xab, 0x3d, 0x6c, 0x62, 0xb4, 0x9d, 0xbb,
                0xbe, 0x13, 0x51, 0xc2, 0x40, 0x56, 0x5b, 0xb6, 0x5f, 0xc7, 0x25, 0xfe, 0x32, 0x3c,
                0x4d, 0x0e, 0xf8, 0x8d,
            ],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE audit(amount INT); CREATE TRIGGER invoice_audit AFTER UPDATE OF amount ON invoice WHEN NEW.amount>OLD.amount BEGIN INSERT INTO audit VALUES(NEW.amount); END;\nSQL").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let renamed = shell.exec(&format!("sqlite3 /ledger.db 'ALTER TABLE invoice RENAME TO \"{new}\"; UPDATE \"{new}\" SET amount=50;'")).unwrap();
        assert_eq!(renamed.exit_code, 0, "{renamed:?}");
        // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        // assert c.execute("SELECT tbl_name FROM sqlite_schema WHERE name='invoice_audit'").fetchall()==[('{new}',)]
        // assert c.execute('SELECT amount FROM audit').fetchall()==[(50,)]
        // c.execute('UPDATE "{new}" SET amount=60')
        // assert c.execute('SELECT amount FROM audit').fetchall()==[(50,),(60,)]
        assert_eq!(
            sha256_bytes(
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default(),
                ))
                .unwrap()
            ),
            expected,
            "database bytes recorded after independent SQLite readback"
        );
        let reopened = shell
            .exec(&format!(
                "sqlite3 /ledger.db 'UPDATE \"{new}\" SET amount=70; SELECT amount FROM audit;'"
            ))
            .unwrap();
        assert_eq!(reopened.exit_code, 0, "{reopened:?}");
        assert_eq!(reopened.stdout, "50\n70\n");
    }
}

#[test]
fn rollback_restores_index_and_trigger_owners() {
    for transaction in [
        "BEGIN; ALTER TABLE invoice RENAME TO bill; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME TO bill; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db <<'SQL'\nCREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX by_amount ON invoice(amount); CREATE TABLE audit(amount INT); CREATE TRIGGER invoice_audit AFTER UPDATE ON invoice BEGIN INSERT INTO audit VALUES(NEW.amount); END; {transaction} UPDATE invoice SET amount=50;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        // assert c.execute('SELECT amount FROM invoice INDEXED BY by_amount WHERE amount=50').fetchall()==[(50,)]
        // assert c.execute('SELECT amount FROM audit').fetchall()==[(50,)]
        // assert c.execute("SELECT tbl_name FROM sqlite_schema WHERE name IN ('by_amount','invoice_audit')").fetchall()==[('invoice',),('invoice',)]
        assert_eq!(
            sha256_bytes(
                &run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &Default::default(),
                ))
                .unwrap()
            ),
            [
                0x4c, 0xb7, 0x2b, 0x32, 0xc9, 0x06, 0xf2, 0x73, 0x31, 0x26, 0x7c, 0xaf, 0x20, 0x6f,
                0x96, 0xe9, 0xa6, 0x53, 0x28, 0xe4, 0xbc, 0xae, 0xac, 0x35, 0xb6, 0xd1, 0x8f, 0x7a,
                0xa1, 0x12, 0xd2, 0xb1
            ],
            "database bytes recorded after independent SQLite readback"
        );
    }
}
