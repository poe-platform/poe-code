// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn renamed_invoice_key_accepts_payment_in_independent_sqlite() {
    for (key, fixture, expected) in [
        (
            "id INTEGER PRIMARY KEY",
            include_bytes!("../fixtures/sqlite-rename/foreign-key.db.gz").as_slice(),
            [
                0x9f, 0x58, 0x8a, 0x72, 0x7f, 0xdf, 0x03, 0x78, 0xd3, 0x3d, 0xa3, 0x0a, 0xad, 0x15,
                0x90, 0x88, 0x02, 0x53, 0x94, 0xbc, 0x36, 0x37, 0xbf, 0xda, 0xd4, 0x04, 0xc3, 0xbf,
                0xd3, 0xc0, 0xd9, 0xb8,
            ],
        ),
        (
            "id INTEGER, PRIMARY KEY(id)",
            include_bytes!("../fixtures/sqlite-rename/foreign-key-table-constraint.db.gz")
                .as_slice(),
            [
                0xa2, 0x28, 0x24, 0x4f, 0xd4, 0xac, 0xc0, 0x6d, 0x65, 0xe4, 0x61, 0x0e, 0xb0, 0x23,
                0xe7, 0x51, 0x03, 0x84, 0x1f, 0x4c, 0xa9, 0x22, 0x9d, 0xa3, 0x37, 0x83, 0x83, 0xc1,
                0x0b, 0x62, 0x00, 0xdc,
            ],
        ),
    ] {
        for imported in [true, false] {
            let setup = format!(
                "CREATE TABLE invoice({key}); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7);"
            );
            let (mut shell, fs) = Shell::with_memory_fs();
            if imported {
                let database = gzip_decompress(fixture).unwrap();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/ledger.db",
                    &database,
                    &Default::default(),
                ))
                .unwrap();
            } else {
                let result = shell
                    .exec(&format!("sqlite3 /ledger.db '{setup}'"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let migration = shell
                .exec_with_options(
                    "sqlite3 ledger.db 'ALTER TABLE INVOICE RENAME COLUMN ID TO number;'",
                    ExecOptions {
                        cwd: Some("/".into()),
                        env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(migration.exit_code, 0, "{migration:?}");
            assert_eq!(migration.stderr, "");
            assert!(!migration.used_typescript_bridge);
            // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
            // schema=dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='table'"))
            // assert 'PRIMARY KEY' in schema['invoice'].upper(), schema
            // assert c.execute('PRAGMA table_info(invoice)').fetchall()==[(0,'number','INTEGER',0,None,1)], schema
            // assert c.execute('PRAGMA foreign_key_list(payment)').fetchall()==[(0,0,'invoice','invoice_id','number','NO ACTION','NO ACTION','NONE')], schema
            // c.execute('PRAGMA foreign_keys=ON')
            // c.execute('INSERT INTO payment VALUES(7)')
            // assert c.execute('SELECT invoice_id FROM payment').fetchall()==[(7,)]
            // try:
            //     c.execute('INSERT INTO payment VALUES(8)')
            // except sqlite3.IntegrityError:
            //     pass
            // else:
            //     raise AssertionError('foreign key enforcement lost')
            // c.execute('INSERT INTO invoice DEFAULT VALUES')
            // assert c.execute('SELECT rowid,number FROM invoice ORDER BY number').fetchall()==[(7,7),(8,8)]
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
            let valid = shell.exec("sqlite3 /ledger.db 'PRAGMA foreign_keys=ON; INSERT INTO payment VALUES(7); SELECT invoice_id FROM payment; PRAGMA foreign_key_check;'").unwrap();
            assert_eq!(
                (
                    valid.exit_code,
                    valid.stdout.as_str(),
                    valid.stderr.as_str()
                ),
                (0, "7\n", "")
            );
            let invalid = shell
                .exec("sqlite3 /ledger.db 'PRAGMA foreign_keys=ON; INSERT INTO payment VALUES(8);'")
                .unwrap();
            assert_eq!(invalid.exit_code, 1, "{invalid:?}");
            assert!(
                invalid.stderr.contains("FOREIGN KEY constraint failed"),
                "{invalid:?}"
            );
        }
    }
}

#[test]
fn renamed_composite_key_preserves_reference_scope_and_actions() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec(r#"sqlite3 /ledger.db <<'SQL'
CREATE TABLE other(id INTEGER PRIMARY KEY);
INSERT INTO other VALUES(9);
CREATE TABLE invoice(region TEXT COLLATE NOCASE, id INTEGER, parent INTEGER REFERENCES other(id), PRIMARY KEY(region,id)) WITHOUT ROWID;
CREATE TABLE payment(region TEXT, id INTEGER, note TEXT DEFAULT 'id', FOREIGN KEY(region,id) REFERENCES invoice(region,id) ON UPDATE CASCADE ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE unrelated(id INTEGER REFERENCES other(id));
INSERT INTO invoice VALUES('West',7,9);
ALTER TABLE invoice RENAME COLUMN id TO number;
PRAGMA foreign_keys=ON;
INSERT INTO payment(region,id) VALUES('west',7);
SQL"#).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    // assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(payment)')]==[('region','region'),('id','number')]
    // assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(invoice)')]==[('parent','id')]
    // assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(unrelated)')]==[('id','id')]
    // schema=dict(c.execute("SELECT name,sql FROM sqlite_schema WHERE type='table'"))
    // assert 'WITHOUT ROWID' in schema['invoice'], schema
    // assert 'DEFERRABLE INITIALLY DEFERRED' in schema['payment'], schema
    // assert c.execute('SELECT * FROM payment').fetchall()==[('west',7,'id')]
    // c.execute('PRAGMA foreign_keys=ON')
    // c.execute('UPDATE invoice SET number=8')
    // assert c.execute('SELECT id FROM payment').fetchall()==[(8,)]
    // c.execute('DELETE FROM invoice')
    // assert c.execute('SELECT * FROM payment').fetchall()==[]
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
            0x27, 0x19, 0xd2, 0xf0, 0x4e, 0xda, 0xed, 0x90, 0x96, 0x75, 0x3d, 0x81, 0xc8, 0xd8,
            0x7d, 0x85, 0xf0, 0x44, 0x84, 0x4f, 0x90, 0x21, 0xdd, 0xbf, 0x40, 0xe1, 0x34, 0x24,
            0xe0, 0x6a, 0xdc, 0x60
        ],
        "database bytes recorded after independent SQLite readback"
    );
}

#[test]
fn renamed_self_reference_and_implicit_parent_key_survive_reopening() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE invoice(id INTEGER PRIMARY KEY, parent INTEGER REFERENCES invoice(id)); CREATE TABLE payment(id INTEGER REFERENCES invoice); INSERT INTO invoice VALUES(7,NULL); ALTER TABLE invoice RENAME COLUMN id TO number; PRAGMA foreign_keys=ON; INSERT INTO invoice VALUES(8,7); INSERT INTO payment VALUES(8);'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    // assert c.execute('PRAGMA foreign_key_check').fetchall()==[]
    // assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(invoice)')]==[('parent','number')]
    // assert [r[3:5] for r in c.execute('PRAGMA foreign_key_list(payment)')]==[('id',None)]
    // c.execute('PRAGMA foreign_keys=ON')
    // c.execute('INSERT INTO invoice VALUES(9,8)')
    // c.execute('INSERT INTO payment VALUES(9)')
    assert_eq!(
        sha256_bytes(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap()
        ),
        [
            0x23, 0x49, 0xdd, 0x15, 0xcb, 0x45, 0x17, 0xb6, 0xa5, 0xae, 0x68, 0x6f, 0xd3, 0x72,
            0xd2, 0xb3, 0x91, 0xe8, 0x04, 0xea, 0xf7, 0xec, 0xf2, 0x38, 0x61, 0xa5, 0x45, 0x8e,
            0xc7, 0x6e, 0xa9, 0xf6
        ],
        "database bytes recorded after independent SQLite readback"
    );
}

#[test]
fn rollback_restores_parent_and_child_key_names() {
    for transaction in [
        "BEGIN; ALTER TABLE invoice RENAME COLUMN id TO number; ROLLBACK;",
        "SAVEPOINT s; ALTER TABLE invoice RENAME COLUMN id TO number; ROLLBACK TO s; RELEASE s;",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 /db 'CREATE TABLE invoice(id INTEGER PRIMARY KEY); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7); {transaction} PRAGMA foreign_keys=ON; INSERT INTO payment VALUES(7);'")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
        // assert c.execute('PRAGMA table_info(invoice)').fetchone()[1]=='id'
        // assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[4]=='id'
        // c.execute('PRAGMA foreign_keys=ON')
        // c.execute('INSERT INTO payment VALUES(7)')
        assert_eq!(
            sha256_bytes(
                &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap()
            ),
            [
                0x4b, 0x47, 0x8b, 0x21, 0xba, 0xb4, 0x8c, 0x96, 0x77, 0x16, 0x0b, 0x81, 0x90, 0x86,
                0x8f, 0x40, 0x81, 0x0c, 0x80, 0xe8, 0xd1, 0x56, 0x92, 0xf8, 0x0d, 0xbf, 0x68, 0x96,
                0x22, 0xdb, 0x57, 0x57
            ],
            "database bytes recorded after independent SQLite readback"
        );
    }
}

#[test]
fn quoted_parent_key_name_preserves_literals_and_constraint_names() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec(
            r#"sqlite3 /db <<'SQL'
CREATE TABLE invoice(id INTEGER CONSTRAINT id PRIMARY KEY, label TEXT DEFAULT 'id', CHECK(id > 0));
CREATE TABLE payment(id INTEGER REFERENCES invoice(id), label TEXT DEFAULT 'id');
INSERT INTO invoice(id) VALUES(7);
ALTER TABLE invoice RENAME COLUMN id TO "invoice number";
SQL"#,
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    // assert c.execute('SELECT * FROM invoice').fetchall()==[(7,'id')]
    // assert c.execute('PRAGMA foreign_key_list(payment)').fetchone()[4]=='invoice number'
    // assert 'CONSTRAINT id PRIMARY KEY' in c.execute("SELECT sql FROM sqlite_schema WHERE name='invoice'").fetchone()[0]
    // c.execute('PRAGMA foreign_keys=ON')
    // c.execute('INSERT INTO payment(id) VALUES(7)')
    // assert c.execute('SELECT * FROM payment').fetchall()==[(7,'id')]
    assert_eq!(
        sha256_bytes(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap()
        ),
        [
            0x56, 0xd1, 0x1d, 0x7a, 0x1c, 0x40, 0xd1, 0xe0, 0xf7, 0x0b, 0xc6, 0x7e, 0x5a, 0x1f,
            0xb7, 0x7d, 0xbb, 0x86, 0x88, 0x88, 0x24, 0x2c, 0xce, 0x9d, 0x61, 0x33, 0x32, 0x0b,
            0x60, 0x1b, 0x42, 0x16
        ],
        "database bytes recorded after independent SQLite readback"
    );
}

#[test]
fn quoted_parent_table_preserves_key_and_storage_types_after_later_write() {
    // Native input SQL: CREATE TABLE "invoice"(id INTEGER PRIMARY KEY,label TEXT); CREATE TABLE payment(invoice_id INTEGER REFERENCES invoice(id)); INSERT INTO invoice VALUES(7,'invoice');
    let database = gzip_decompress(include_bytes!(
        "../fixtures/sqlite-rename/quoted-parent.db.gz"
    ))
    .unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/ledger.db",
        &database,
        &Default::default(),
    ))
    .unwrap();
    let migration = shell
        .exec("sqlite3 /ledger.db 'ALTER TABLE invoice RENAME COLUMN id TO number;'")
        .unwrap();
    assert_eq!((migration.exit_code, migration.stderr.as_str()), (0, ""));
    let later = shell
        .exec("sqlite3 /ledger.db 'CREATE TABLE unrelated(note TEXT);'")
        .unwrap();
    assert_eq!((later.exit_code, later.stderr.as_str()), (0, ""));
    // assert c.execute('PRAGMA integrity_check').fetchall()==[('ok',)]
    // assert c.execute('SELECT number,typeof(number),label FROM invoice').fetchall()==[(7,'integer','invoice')]
    // assert c.execute('PRAGMA table_info(invoice)').fetchone()[5]==1
    // c.execute('PRAGMA foreign_keys=ON')
    // c.execute('INSERT INTO payment VALUES(7)')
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
            0x36, 0x9c, 0x54, 0x08, 0xc4, 0xa3, 0xe0, 0x87, 0x22, 0xb5, 0xdf, 0x4c, 0x1e, 0xa1,
            0x8a, 0x7a, 0x16, 0x4e, 0xc7, 0xd9, 0xf7, 0x55, 0xb7, 0xde, 0x39, 0xfd, 0x80, 0x8a,
            0x83, 0x43, 0x86, 0x51
        ],
        "database bytes recorded after independent SQLite readback"
    );
}

#[test]
fn renamed_csv_column_keeps_numeric_looking_text() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.csv",
        b"id,label\n0012,invoice\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /db <<'SQL'\n.mode csv\n.import /data.csv invoice\nALTER TABLE invoice RENAME COLUMN id TO number;\n.mode json\nSELECT number,label FROM invoice;\nSQL").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "[{\"number\":\"0012\",\"label\":\"invoice\"}]\n"
    );
    // assert c.execute('SELECT number,typeof(number),label FROM invoice').fetchall()==[('0012','text','invoice')]
    assert_eq!(
        sha256_bytes(
            &run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap()
        ),
        [
            0xfb, 0xba, 0x3c, 0x51, 0xaa, 0x70, 0x7e, 0xeb, 0xed, 0x83, 0x75, 0x0b, 0x3c, 0xf2,
            0x73, 0xf4, 0x05, 0x65, 0x41, 0xfe, 0xe6, 0x1a, 0xaf, 0xbe, 0xcb, 0x10, 0x81, 0x03,
            0x6f, 0x9e, 0xf2, 0x7a
        ],
        "database bytes recorded after independent SQLite readback"
    );
}
