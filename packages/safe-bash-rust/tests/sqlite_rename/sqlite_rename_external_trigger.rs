// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn renamed_column_preserves_postings_from_another_tables_trigger() {
    let setup = "CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(n INT); CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.n; END;";
    for imported in [true, false] {
        let (mut shell, fs) = Shell::with_memory_fs();
        if imported {
            let bytes = gzip_decompress(include_bytes!(
                "../fixtures/sqlite-rename/external-postings.db.gz"
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
        } else {
            let result = shell
                .exec(&format!("sqlite3 /ledger.db '{setup}'"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
        }
        let result = shell
            .exec("sqlite3 /ledger.db 'ALTER TABLE invoice RENAME COLUMN amount TO gross;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        // c.execute('INSERT INTO booking VALUES(5)')
        // assert c.execute('SELECT gross FROM invoice').fetchall()==[(45,)]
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
                0x24, 0xed, 0xe1, 0x31, 0x73, 0xe9, 0xd0, 0xea, 0xe4, 0xc2, 0x2f, 0x5b, 0x98, 0xaa,
                0x11, 0xe2, 0xf7, 0xdc, 0xc3, 0x75, 0x9d, 0x85, 0xd8, 0x77, 0xf8, 0x53, 0x08, 0x50,
                0x41, 0xbf, 0xc5, 0xf1
            ],
            "database bytes recorded after independent SQLite readback"
        );
        let result = shell
            .exec("sqlite3 /ledger.db 'INSERT INTO booking VALUES(5); SELECT gross FROM invoice;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "45\n");
    }
}

#[test]
fn external_trigger_rewrites_only_bound_columns_in_each_statement_and_subquery() {
    let (mut shell, fs) = Shell::with_memory_fs();
    // Native input SQL:
    // CREATE TABLE invoice(amount INT);
    // INSERT INTO invoice VALUES(40);
    // CREATE TABLE booking(amount INT);
    // INSERT INTO booking VALUES(0);
    // CREATE TABLE other(amount INT);
    // INSERT INTO other VALUES(1);
    // CREATE TABLE audit(amount INT, note TEXT);
    // CREATE TRIGGER post AFTER UPDATE OF amount ON booking
    // WHEN (SELECT amount FROM invoice)>0 AND NEW.amount>OLD.amount
    // BEGIN
    //     UPDATE OR REPLACE invoice SET "amount"="amount"+NEW.amount
    //         WHERE invoice.amount>(SELECT max(amount) FROM other);
    //     INSERT INTO audit(amount,note) SELECT i.amount,'amount NEW.amount' FROM invoice AS i;
    //     INSERT INTO invoice(amount) VALUES(NEW.amount);
    //     DELETE FROM invoice WHERE amount<10;
    //     UPDATE other SET amount=amount+NEW.amount;
    // END;

    let bytes = gzip_decompress(include_bytes!(
        "../fixtures/sqlite-rename/external-bound-columns.db.gz"
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/ledger.db",
        &bytes,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /ledger.db 'ALTER TABLE INVOICE RENAME COLUMN AMOUNT TO gross;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    // c.execute('UPDATE booking SET amount=5')
    // assert c.execute('SELECT gross FROM invoice').fetchall()==[(45,)]
    // assert c.execute('SELECT * FROM audit').fetchall()==[(45,'amount NEW.amount')]
    // assert c.execute('SELECT amount FROM other').fetchall()==[(6,)]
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
            0x8e, 0x67, 0xe0, 0x14, 0x10, 0x6a, 0x74, 0xbc, 0xa4, 0xf8, 0x87, 0x2a, 0xe9, 0x00,
            0x3e, 0xb3, 0xd6, 0xf0, 0x5f, 0xb1, 0xf8, 0x78, 0xd9, 0x93, 0x66, 0xe1, 0x17, 0x78,
            0xfa, 0x3c, 0xef, 0x94
        ],
        "database bytes recorded after independent SQLite readback"
    );
}

#[test]
fn external_trigger_rename_rolls_back_with_the_table() {
    for transaction in [
        "BEGIN; ALTER TABLE invoice RENAME COLUMN amount TO gross; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME COLUMN amount TO gross; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /ledger.db 'CREATE TABLE invoice(amount INT); INSERT INTO invoice VALUES(40); CREATE TABLE booking(n INT); CREATE TRIGGER post AFTER INSERT ON booking BEGIN UPDATE invoice SET amount=amount+NEW.n; END; {transaction}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        // c.execute('INSERT INTO booking VALUES(5)')
        // assert c.execute('SELECT amount FROM invoice').fetchall()==[(45,)]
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
                0x59, 0x8d, 0x82, 0x61, 0x42, 0xd9, 0x4a, 0x42, 0x8d, 0x27, 0x4a, 0x5d, 0x48, 0x8f,
                0xe6, 0x0d, 0x2d, 0x03, 0x90, 0xfb, 0x01, 0x60, 0x11, 0xf1, 0x79, 0x0c, 0x0b, 0x79,
                0xdb, 0x27, 0x6b, 0x45
            ],
            "database bytes recorded after independent SQLite readback"
        );
    }
}
