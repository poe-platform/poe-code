// Native fixture and readback recorded with SQLite 3.45.1 / Python 3.12.3.
// All native assertions passed with identical bytes in three fresh processes.
use safe_bash_checksum_engine::sha256_bytes;
use safe_bash_rust::commands::codecs::gzip_decompress;
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_rewrite_preserves_added_column_defaults_and_explicit_nulls() {
    // Native input SQL:
    // CREATE TABLE t(id INTEGER PRIMARY KEY);
    // INSERT INTO t VALUES(10);
    // ALTER TABLE t ADD COLUMN note TEXT DEFAULT 'pending';
    // ALTER TABLE t ADD COLUMN count INTEGER DEFAULT 7;
    // ALTER TABLE t ADD COLUMN optional TEXT;
    // ALTER TABLE t ADD COLUMN empty TEXT DEFAULT NULL;
    // INSERT INTO t VALUES(11,NULL,NULL,NULL,NULL);
    let fixture = gzip_decompress(include_bytes!(
        "../fixtures/sqlite-added-column-defaults.db.gz"
    ))
    .unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        &fixture,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    // Native readback of these exact output bytes:
    // SELECT * FROM t ORDER BY id => [(10, 'pending', 7, None, None), (11, None, None, None, None)]
    // SELECT * FROM separate => [('7',)]
    // PRAGMA integrity_check => [('ok',)]
    assert_eq!(
        sha256_bytes(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &Default::default(),
            ))
            .unwrap()
        ),
        [
            0xc1, 0x6a, 0xc8, 0xe2, 0x0b, 0x2d, 0x19, 0xf3, 0x79, 0x50, 0x0d, 0x17, 0x6b, 0xc9,
            0x8a, 0xc7, 0x50, 0xbc, 0xc5, 0x6e, 0x5f, 0x42, 0xe3, 0x50, 0x72, 0xf1, 0xaf, 0x77,
            0xe9, 0x40, 0xad, 0x02,
        ],
        "database bytes recorded after independent SQLite readback"
    );
}
