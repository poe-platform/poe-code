// Native fixtures and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_reads_imported_database_after_generated_source_rename() {
    // Native input SQL: CREATE TABLE sale(net INT, total INT AS({expression}) STORED);
    // INSERT INTO sale(net) VALUES(7);
    for (expression, fixture, expected) in [
        (
            "net*2",
            include_bytes!("../fixtures/sqlite-rename/generated-lower.db.gz").as_slice(),
            [
                0xef, 0xf6, 0xa3, 0x73, 0x9b, 0xfb, 0x02, 0x19, 0xba, 0x92, 0x26, 0x63, 0x0a, 0xa2,
                0x40, 0xc8, 0xcf, 0x17, 0x9e, 0x9a, 0x45, 0x34, 0x93, 0x30, 0xad, 0x9a, 0x10, 0x31,
                0x17, 0xf5, 0xe2, 0xf7,
            ],
        ),
        (
            "NET*2",
            include_bytes!("../fixtures/sqlite-rename/generated-upper.db.gz").as_slice(),
            [
                0xef, 0xf6, 0xa3, 0x73, 0x9b, 0xfb, 0x02, 0x19, 0xba, 0x92, 0x26, 0x63, 0x0a, 0xa2,
                0x40, 0xc8, 0xcf, 0x17, 0x9e, 0x9a, 0x45, 0x34, 0x93, 0x30, 0xad, 0x9a, 0x10, 0x31,
                0x17, 0xf5, 0xe2, 0xf7,
            ],
        ),
        (
            "\"net\"*2",
            include_bytes!("../fixtures/sqlite-rename/generated-double.db.gz").as_slice(),
            [
                0x38, 0xd1, 0x90, 0xff, 0x54, 0x3d, 0xd7, 0xa8, 0x77, 0xc8, 0x72, 0x2b, 0x57, 0xb2,
                0x03, 0xaa, 0x48, 0x48, 0x5a, 0x88, 0x4f, 0xef, 0x28, 0x90, 0x8e, 0x4c, 0x8e, 0xb0,
                0xdb, 0x83, 0x39, 0x04,
            ],
        ),
        (
            "`net`*2",
            include_bytes!("../fixtures/sqlite-rename/generated-backtick.db.gz").as_slice(),
            [
                0x55, 0x16, 0x0c, 0x03, 0xf7, 0x1b, 0xaf, 0x7a, 0xa7, 0xb2, 0x32, 0x94, 0x36, 0xdd,
                0x03, 0xa1, 0xcc, 0x8c, 0x34, 0x58, 0xb0, 0xdd, 0x3e, 0xcd, 0x8d, 0x73, 0xb7, 0xff,
                0xfa, 0x4a, 0xff, 0xd5,
            ],
        ),
        (
            "[net]*2",
            include_bytes!("../fixtures/sqlite-rename/generated-bracket.db.gz").as_slice(),
            [
                0x9d, 0xfb, 0x84, 0x19, 0x0c, 0x0d, 0x2d, 0x37, 0x96, 0x4d, 0xbe, 0x76, 0x42, 0x19,
                0xb1, 0x5e, 0xc0, 0x28, 0xb3, 0xab, 0xa6, 0x5d, 0xea, 0xef, 0x34, 0x5c, 0xb2, 0xf4,
                0x93, 0x10, 0xf1, 0xf9,
            ],
        ),
    ] {
        let database = gzip_decompress(fixture).unwrap();
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            &database,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("sqlite3 /ledger.db 'ALTER TABLE sale RENAME COLUMN net TO amount;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stderr, "");
        // PRAGMA integrity_check => [('ok',)]
        // SELECT amount,total FROM sale => [(7,14)]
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
            "database bytes recorded after independent SQLite readback"
        );
    }
}

#[test]
fn renamed_generated_source_persists_and_recomputes() {
    for expression in ["net*2", "NET*2", "\"net\"*2", "`net`*2"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec(&format!(
            "sqlite3 /ledger.db <<'SQL'\nCREATE TABLE sale(net INT, total INT AS({expression}) STORED); INSERT INTO sale(net) VALUES(7); ALTER TABLE sale RENAME COLUMN net TO amount;\nSQL"
        )).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let schema = shell
            .exec("sqlite3 /ledger.db \"SELECT sql FROM sqlite_schema WHERE name='sale'\"")
            .unwrap();
        assert!(schema.stdout.contains("amount"), "{schema:?}");
        assert!(
            !schema.stdout.to_ascii_lowercase().contains("net"),
            "{schema:?}"
        );
        for (sql, expected) in [
            ("SELECT amount,total FROM sale", "7|14\n"),
            (
                "UPDATE sale SET amount=8; SELECT amount,total FROM sale",
                "8|16\n",
            ),
            (
                "INSERT INTO sale(amount) VALUES(9); SELECT amount,total FROM sale ORDER BY amount",
                "8|16\n9|18\n",
            ),
        ] {
            let result = shell.exec(&format!("sqlite3 /ledger.db '{sql}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, expected, "{expression}");
        }
    }
}

#[test]
fn renamed_generated_column_preserves_expression_and_dependents() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /db 'CREATE TABLE t(net INT, total INT AS(net*2) STORED, extra INT AS(total+1) STORED); INSERT INTO t(net) VALUES(7); ALTER TABLE t RENAME COLUMN total TO subtotal;' && sqlite3 /db 'UPDATE t SET net=8; SELECT * FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "8|16|17\n");
}
