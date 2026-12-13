// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn renamed_indexed_table_or_column_remains_readable_by_independent_sqlite() {
    for (setup, migration, fixture, expected) in [
        // SELECT amount FROM bill INDEXED BY by_amount WHERE amount=40 => [(40,)]
        // SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name => [('by_amount',)]
        (
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX by_amount ON invoice(amount);",
            "ALTER TABLE invoice RENAME TO bill;",
            include_bytes!("../fixtures/sqlite-rename/index-table.db.gz").as_slice(),
            [
                [
                    0x06, 0x2f, 0x0d, 0xfc, 0x06, 0xba, 0xea, 0x7a, 0xf6, 0xf1, 0xc8, 0x12, 0x19,
                    0xf8, 0x7a, 0x91, 0x49, 0x5a, 0xef, 0x0c, 0x2b, 0x77, 0xcd, 0xb0, 0x8c, 0x06,
                    0xac, 0xdd, 0xb9, 0x22, 0xf6, 0xbb,
                ],
                [
                    0x66, 0x11, 0x38, 0x11, 0x13, 0x75, 0x56, 0x67, 0x18, 0x11, 0x0d, 0x10, 0x73,
                    0x91, 0x52, 0x49, 0xab, 0x1c, 0x07, 0x19, 0xcd, 0xaa, 0x3c, 0x6a, 0x9e, 0x37,
                    0x85, 0xcb, 0xbb, 0xb5, 0x2e, 0x74,
                ],
            ],
        ),
        // SELECT invoice,label,(SELECT amount FROM history) FROM bill INDEXED BY invoice_idx WHERE label='invoice' => [(41, 'invoice', 41)]
        // SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name => [('invoice_idx',)]
        (
            "CREATE TABLE invoice(invoice INT, label TEXT); INSERT INTO invoice VALUES(40,'invoice'); CREATE UNIQUE INDEX invoice_idx ON invoice(invoice DESC) WHERE label='invoice'; CREATE TABLE history(amount); CREATE TRIGGER invoice_log AFTER UPDATE ON invoice BEGIN INSERT INTO history VALUES(NEW.invoice); END;",
            "ALTER TABLE INVOICE RENAME TO bill; UPDATE bill SET invoice=41;",
            include_bytes!("../fixtures/sqlite-rename/index-trigger.db.gz").as_slice(),
            [
                [
                    0x7b, 0xca, 0x87, 0xcd, 0xb1, 0xb2, 0xf0, 0x6d, 0x97, 0x15, 0x06, 0x92, 0x00,
                    0x9c, 0x66, 0xf9, 0xc4, 0x20, 0xe0, 0xcb, 0x0b, 0x22, 0x46, 0x06, 0x62, 0xef,
                    0x56, 0xc0, 0xf7, 0x72, 0x2e, 0xd5,
                ],
                [
                    0xc5, 0xac, 0x33, 0xb9, 0xa5, 0xc6, 0x39, 0x9c, 0x12, 0x2d, 0x28, 0x06, 0x1c,
                    0x7b, 0xc2, 0xbf, 0x71, 0x4b, 0x1d, 0x04, 0xfe, 0x78, 0x8d, 0x6d, 0x1d, 0x15,
                    0x9d, 0x44, 0xa0, 0xf1, 0x8c, 0x97,
                ],
            ],
        ),
        // SELECT gross FROM invoice INDEXED BY by_amount WHERE gross=40 => [(40,)]
        // SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name => [('by_amount',)]
        (
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX by_amount ON invoice(amount);",
            "ALTER TABLE invoice RENAME COLUMN amount TO gross;",
            include_bytes!("../fixtures/sqlite-rename/index-table.db.gz").as_slice(),
            [
                [
                    0x30, 0xf7, 0x8d, 0xd2, 0x7e, 0xb9, 0xa2, 0x0e, 0x54, 0x6d, 0xc1, 0xcd, 0x24,
                    0x4f, 0xef, 0xd9, 0xe0, 0x50, 0xff, 0x81, 0x6d, 0xac, 0xbe, 0xa9, 0x3a, 0x8c,
                    0x9a, 0x41, 0x06, 0xc2, 0x6a, 0xfb,
                ],
                [
                    0xdb, 0x13, 0xfa, 0x3c, 0x17, 0x4a, 0xd4, 0x31, 0x5b, 0xb6, 0x84, 0x74, 0x07,
                    0x7d, 0x9c, 0x92, 0x0b, 0x10, 0x2e, 0x7c, 0xc9, 0x91, 0x03, 0x54, 0x2a, 0x9d,
                    0xa7, 0x71, 0x58, 0x2c, 0x9b, 0x85,
                ],
            ],
        ),
        // SELECT gross,amount_extra,label FROM amount INDEXED BY by_amount WHERE gross>20 AND label='amount' ORDER BY gross DESC,amount_extra => [(40, 2, 'amount')]
        // SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name => [('by_amount',)]
        (
            "CREATE TABLE amount(amount INT, amount_extra INT, label TEXT); INSERT INTO amount VALUES(40,2,'amount'),(10,1,'other'); CREATE INDEX by_amount ON amount(AMOUNT DESC,amount_extra) WHERE amount>20 AND label='amount';",
            "ALTER TABLE amount RENAME COLUMN amount TO gross;",
            include_bytes!("../fixtures/sqlite-rename/index-partial.db.gz").as_slice(),
            [
                [
                    0x57, 0xe9, 0x65, 0x74, 0xc0, 0x77, 0x90, 0xa0, 0x23, 0xdc, 0xb4, 0x3a, 0xa6,
                    0x95, 0xa8, 0x84, 0x22, 0x77, 0xf1, 0xab, 0x33, 0xb1, 0xa2, 0x77, 0xce, 0xd2,
                    0xe1, 0x5f, 0x22, 0xec, 0x19, 0xf0,
                ],
                [
                    0x09, 0xf9, 0x2c, 0xbd, 0xba, 0x99, 0x06, 0xb4, 0xd2, 0x40, 0x58, 0x1b, 0xc7,
                    0x3e, 0xa0, 0x1c, 0xa1, 0xdc, 0x0d, 0x85, 0x38, 0x2b, 0xfb, 0x64, 0x91, 0x0e,
                    0x14, 0xc3, 0x66, 0x26, 0xa5, 0xba,
                ],
            ],
        ),
        // SELECT gross FROM invoice INDEXED BY amount WHERE gross=40 => [(40,)]
        // SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name => [('amount',)]
        (
            "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE INDEX amount ON invoice(amount);",
            "ALTER TABLE invoice RENAME COLUMN amount TO gross;",
            include_bytes!("../fixtures/sqlite-rename/index-name.db.gz").as_slice(),
            [
                [
                    0xff, 0xa8, 0x68, 0x61, 0x82, 0x7c, 0xa2, 0x93, 0x84, 0x71, 0x2d, 0x2b, 0xba,
                    0x92, 0x07, 0x8e, 0xd5, 0x85, 0x4f, 0x0d, 0xdc, 0xc8, 0xda, 0x3d, 0x85, 0x71,
                    0x6d, 0xf6, 0x9c, 0xbb, 0xdb, 0x09,
                ],
                [
                    0x1c, 0x1e, 0x11, 0x78, 0x89, 0x64, 0xe4, 0x72, 0x3c, 0x1d, 0x11, 0xd9, 0xcd,
                    0x62, 0xd2, 0xc6, 0x63, 0xf3, 0xa8, 0xaf, 0x18, 0xbc, 0x9e, 0xcb, 0x27, 0x88,
                    0x38, 0x84, 0x2a, 0xb5, 0x63, 0xbf,
                ],
            ],
        ),
        // SELECT gross FROM invoice INDEXED BY by_amount WHERE abs(gross)=40 => [(-40,)]
        // SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name => [('by_amount',)]
        (
            "CREATE TABLE invoice(abs INT); INSERT INTO invoice VALUES(-40),(10); CREATE INDEX by_amount ON invoice(abs(`abs`),`abs` DESC);",
            "ALTER TABLE invoice RENAME COLUMN abs TO gross;",
            include_bytes!("../fixtures/sqlite-rename/index-expression.db.gz").as_slice(),
            [
                [
                    0xc6, 0x01, 0x46, 0x7f, 0x59, 0x4c, 0xce, 0xa7, 0x5c, 0x6e, 0xe7, 0xae, 0x95,
                    0x77, 0x3a, 0x5c, 0xef, 0xa1, 0x2d, 0x01, 0x56, 0xc4, 0xf7, 0x81, 0xb0, 0xfa,
                    0xd0, 0x49, 0x33, 0xa4, 0x9f, 0x97,
                ],
                [
                    0xce, 0xf0, 0x74, 0x49, 0xb3, 0x47, 0xe0, 0x43, 0xfc, 0x0b, 0xaa, 0xec, 0xdc,
                    0x48, 0xff, 0x73, 0xaa, 0x70, 0xd8, 0x01, 0xc0, 0xda, 0xe8, 0xb8, 0xd6, 0xd6,
                    0xc5, 0x4b, 0x6e, 0x12, 0xbf, 0x91,
                ],
            ],
        ),
    ] {
        // Native and Rust migrations returned the query results above;
        // native integrity_check returned [('ok',)] before each readback.
        let pristine = gzip_decompress(fixture).unwrap();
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
                sha256_bytes(
                    &run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/ledger.db",
                        &Default::default()
                    ))
                    .unwrap()
                ),
                expected[0],
                "database bytes recorded after independent SQLite readback: {setup}, imported={imported}"
            );
            // A later writer must also rebuild the index using the renamed column.
            let result = shell
                .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT);'")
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
                expected[1],
                "database bytes recorded after independent SQLite readback: {setup}, imported={imported}"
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
        // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        // assert c.execute('SELECT gross FROM invoice INDEXED BY by_amount ORDER BY gross').fetchall()==[(40,),(50,)]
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
                0x78, 0xdf, 0x2c, 0xea, 0x0b, 0xc8, 0x41, 0xe7, 0xfb, 0x77, 0xa9, 0x8f, 0x05, 0xfe,
                0xa0, 0xaa, 0x2d, 0x4b, 0x2a, 0x13, 0xb1, 0xd7, 0xe2, 0x3d, 0xb0, 0x8e, 0xab, 0x66,
                0xe5, 0xe8, 0x0c, 0xf9
            ],
            "database bytes recorded after independent SQLite readback"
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
        // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        // c.execute('INSERT INTO bill VALUES(43)')
        // assert c.execute('SELECT amount FROM history ORDER BY amount').fetchall()==[(41,),(42,),(43,)]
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
                0x9f, 0x31, 0x30, 0x50, 0x88, 0x03, 0xca, 0x80, 0x1b, 0xed, 0x29, 0x7e, 0x67, 0xcb,
                0x5f, 0xdc, 0x6e, 0x09, 0x3d, 0x8c, 0x7d, 0x54, 0xf7, 0x0b, 0x52, 0x56, 0x3c, 0xcf,
                0xca, 0xee, 0xac, 0x06
            ],
            "database bytes recorded after independent SQLite readback"
        );
    }
}
