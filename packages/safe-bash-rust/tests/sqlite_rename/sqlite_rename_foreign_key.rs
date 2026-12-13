// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn renamed_primary_key_preserves_foreign_keys_in_independent_sqlite() {
    for (setup, migration, fixture, expected) in [
        // assert c.execute('PRAGMA table_info(invoice)').fetchall()==[(0,'number','INTEGER',0,None,1)]
        // assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[4]=='number'
        // c.execute('INSERT INTO payment VALUES(7)')
        // assert c.execute('SELECT invoice_id FROM payment').fetchall()==[(7,)]
        (
            "CREATE TABLE invoice(id INTEGER PRIMARY KEY); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7);",
            "ALTER TABLE invoice RENAME COLUMN id TO number;",
            include_bytes!("../fixtures/sqlite-rename/foreign-key.db.gz").as_slice(),
            [
                [
                    0x9f, 0x58, 0x8a, 0x72, 0x7f, 0xdf, 0x03, 0x78, 0xd3, 0x3d, 0xa3, 0x0a, 0xad,
                    0x15, 0x90, 0x88, 0x02, 0x53, 0x94, 0xbc, 0x36, 0x37, 0xbf, 0xda, 0xd4, 0x04,
                    0xc3, 0xbf, 0xd3, 0xc0, 0xd9, 0xb8,
                ],
                [
                    0xd8, 0x9d, 0x4c, 0x3a, 0xc8, 0x9c, 0x52, 0xfb, 0xfa, 0x5c, 0x64, 0x5a, 0xc1,
                    0x19, 0x7c, 0x56, 0xa7, 0x56, 0xec, 0x7f, 0xfd, 0x58, 0x7a, 0x88, 0xd2, 0x41,
                    0x22, 0x4a, 0xc8, 0xe9, 0x72, 0xf6,
                ],
            ],
        ),
        // assert c.execute('PRAGMA foreign_key_list(invoice)').fetchone()[4]=='number'
        // assert c.execute('PRAGMA table_info(payment)').fetchone()[1]=='id'
        // c.execute('INSERT INTO payment VALUES(7)')
        // c.execute('INSERT INTO invoice(parent) VALUES(7)')
        // assert c.execute('SELECT number,label FROM invoice ORDER BY number').fetchall()==[(7,'id'),(8,'id')]
        (
            "CREATE TABLE invoice(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES invoice(id), label TEXT DEFAULT 'id'); CREATE TABLE payment(id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7,NULL,'id');",
            "ALTER TABLE INVOICE RENAME COLUMN ID TO number;",
            include_bytes!("../fixtures/sqlite-rename/foreign-key-self.db.gz").as_slice(),
            [
                [
                    0x34, 0xd0, 0x2b, 0x84, 0x62, 0x4c, 0x23, 0x3f, 0x88, 0x70, 0x8f, 0x68, 0x8f,
                    0x6e, 0x7e, 0x95, 0xa4, 0xd6, 0x91, 0xf7, 0xb9, 0x80, 0x9e, 0x9e, 0x2a, 0xbc,
                    0x7b, 0x06, 0x97, 0x8f, 0x18, 0xc5,
                ],
                [
                    0xfa, 0xe5, 0xe9, 0x75, 0x90, 0xe4, 0xa8, 0xea, 0x90, 0x04, 0x4f, 0xcb, 0xe8,
                    0xb5, 0x75, 0x15, 0xad, 0xf7, 0x56, 0x14, 0xbe, 0x33, 0x6b, 0x8a, 0xa2, 0x5a,
                    0x16, 0x2a, 0x3a, 0xfc, 0xcb, 0x82,
                ],
            ],
        ),
        // assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[3:5]==('invoice_number','number')
        // c.execute('INSERT INTO payment VALUES(7)')
        (
            "CREATE TABLE invoice(id INTEGER PRIMARY KEY); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7);",
            "ALTER TABLE invoice RENAME COLUMN id TO number; ALTER TABLE payment RENAME COLUMN invoice_id TO invoice_number;",
            include_bytes!("../fixtures/sqlite-rename/foreign-key.db.gz").as_slice(),
            [
                [
                    0x4c, 0x5d, 0x46, 0xc4, 0x79, 0xe4, 0x7c, 0xcf, 0x79, 0xa2, 0xab, 0xe2, 0xd4,
                    0x85, 0x37, 0xaf, 0xa8, 0x7b, 0xa6, 0xc2, 0x63, 0x7b, 0x0e, 0x5e, 0x63, 0x28,
                    0xb8, 0xef, 0x9c, 0x62, 0x49, 0x8c,
                ],
                [
                    0x63, 0x84, 0xba, 0x20, 0xad, 0x88, 0x9c, 0xd7, 0xe2, 0x6f, 0x99, 0x0e, 0x37,
                    0xa8, 0x5d, 0xe2, 0x40, 0x42, 0xf5, 0x6c, 0x18, 0xa5, 0x82, 0x06, 0xef, 0xae,
                    0x22, 0xc8, 0x4f, 0x3d, 0xc4, 0x36,
                ],
            ],
        ),
    ] {
        // Native readback enabled foreign_keys, required integrity_check=[('ok',)],
        // ran the case assertions above, and required foreign_key_check=[].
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
            for rewrite in [false, true] {
                if rewrite {
                    let result = shell
                        .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT);'")
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                }
                assert_eq!(
                    sha256_bytes(
                        &run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/ledger.db",
                            &Default::default(),
                        ))
                        .unwrap()
                    ),
                    expected[usize::from(rewrite)],
                    "database bytes recorded after independent SQLite readback"
                );
            }
        }
    }
}

#[test]
fn renamed_foreign_keys_enforce_in_memory_and_roll_back() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(
            "sqlite3 :memory: <<'SQL'\nPRAGMA foreign_keys=ON;
CREATE TABLE invoice(id INTEGER PRIMARY KEY);
CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id));
INSERT INTO invoice VALUES(7);
BEGIN;
ALTER TABLE invoice RENAME COLUMN id TO discarded;
ROLLBACK;
ALTER TABLE invoice RENAME COLUMN id TO number;
INSERT INTO payment VALUES(7);
SELECT number FROM invoice;
INSERT INTO payment VALUES(8);
SQL",
        )
        .unwrap();
    assert_eq!(result.stdout, "7\n");
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("FOREIGN KEY constraint failed"),
        "{result:?}"
    );
}
