use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn unrelated_write_preserves_encoding_and_rows() {
    for (encoding, pristine) in [
        (
            "UTF-8",
            &include_bytes!("../fixtures/sqlite-encoding-invoices-utf-8.db")[..],
        ),
        (
            "UTF-16le",
            &include_bytes!("../fixtures/sqlite-encoding-invoices-utf-16le.db")[..],
        ),
        (
            "UTF-16be",
            &include_bytes!("../fixtures/sqlite-encoding-invoices-utf-16be.db")[..],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/ledger.db",
            pristine,
            &Default::default(),
        ))
        .unwrap();
        for sql in [
            "CREATE TABLE unrelated(note TEXT); INSERT INTO unrelated VALUES(1);",
            "BEGIN; INSERT INTO unrelated VALUES(2); ROLLBACK; INSERT INTO unrelated VALUES(3);",
        ] {
            let result = shell.exec(&format!("sqlite3 /ledger.db '{sql}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let reopened = shell
                .exec("sqlite3 /ledger.db 'SELECT id,code FROM invoices ORDER BY id;'")
                .unwrap();
            assert_eq!(reopened.exit_code, 0, "{encoding}: {reopened:?}");
            assert_eq!(reopened.stdout, "1|Ā\n2|A\n3|B\n", "{encoding}");
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/ledger.db",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(&bytes[56..60], &pristine[56..60], "{encoding}");
        }
    }
}

#[test]
fn encoded_tables_preserve_unicode_values_and_overflow() {
    for (encoding, pristine) in [
        (
            "UTF-8",
            &include_bytes!("../fixtures/sqlite-encoding-unicode-utf-8.db")[..],
        ),
        (
            "UTF-16le",
            &include_bytes!("../fixtures/sqlite-encoding-unicode-utf-16le.db")[..],
        ),
        (
            "UTF-16be",
            &include_bytes!("../fixtures/sqlite-encoding-unicode-utf-16be.db")[..],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/records.db",
            pristine,
            &Default::default(),
        ))
        .unwrap();
        for sql in [
            "CREATE TABLE unrelated(note TEXT);",
            "INSERT INTO unrelated VALUES(7);",
        ] {
            let result = shell.exec(&format!("sqlite3 /records.db '{sql}'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let reopened = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT id,quote(code),quote(data) FROM \"café\" ORDER BY id; SELECT quote(code),id FROM keyed ORDER BY id; SELECT quote(code) FROM original ORDER BY length(code),unicode(code),code; SELECT name FROM sqlite_schema WHERE type='index' ORDER BY name;\nSQL").unwrap();
            assert_eq!(reopened.exit_code, 0, "{encoding}: {reopened:?}");
            // Full typed output recorded with SQLite 3.45.1 for all three encodings.
            assert_eq!(
                sha256_bytes(reopened.stdout.as_bytes()),
                [
                    0x2d, 0x8d, 0x5c, 0x7f, 0x38, 0xae, 0x89, 0x7c, 0xd3, 0x53, 0xf5, 0xb4, 0x0f,
                    0x0f, 0x61, 0x39, 0xe9, 0x85, 0xd1, 0xa6, 0x4e, 0xf4, 0xb8, 0x59, 0x9f, 0x2d,
                    0x24, 0xa0, 0xac, 0x2d, 0x1b, 0xb1
                ],
                "{encoding}"
            );
            let sample = shell.exec("sqlite3 /records.db <<'SQL'\nSELECT count(*) FROM \"café\"; SELECT count(*) FROM keyed; SELECT count(*) FROM original; SELECT id,length(code),unicode(code),typeof(code),typeof(data),hex(data) FROM \"café\" WHERE id IN (1,6,7,8,9) ORDER BY id;\nSQL").unwrap();
            assert_eq!(sample.exit_code, 0, "{encoding}: {sample:?}");
            assert_eq!(
                sample.stdout,
                "309\n309\n309\n1|1|256|text|blob|00FF\n6|1|57344|text|blob|00FF\n7|1|128512|text|blob|00FF\n8|0||text|blob|00FF\n9|6000|28450|text|blob|00FF\n",
                "{encoding}"
            );
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(&bytes[56..60], &pristine[56..60], "{encoding}");
        }
        let next = shell.exec("sqlite3 /records.db <<'SQL'\nINSERT INTO \"café\"(code,data) VALUES('next',x'00ff'); SELECT id FROM \"café\" WHERE code='next';\nSQL").unwrap();
        assert_eq!(next.exit_code, 0, "{encoding}: {next:?}");
        assert_eq!(next.stdout, "310\n", "{encoding}");
    }
}
