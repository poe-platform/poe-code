use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

// Created by SQLite: PRAGMA encoding='<encoding>'; CREATE TABLE t(n TEXT);
// INSERT INTO t VALUES('café漢字😀'); CREATE VIEW original AS SELECT n FROM t;
const DATABASES: &[&[u8]] = &[
    include_bytes!("../fixtures/sqlite-utf-8.db"),
    include_bytes!("../fixtures/sqlite-utf-16le.db"),
    include_bytes!("../fixtures/sqlite-utf-16be.db"),
];

#[test]
fn sqlite_reads_and_preserves_encoded_schema_and_rows() {
    for bytes in DATABASES {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/records.db",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let read = shell
            .exec("sqlite3 /records.db 'SELECT n FROM t;'")
            .unwrap();
        assert_eq!(read.exit_code, 0, "{read:?}");
        assert_eq!(read.stdout, "café漢字😀\n");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &Default::default()
            ))
            .unwrap(),
            *bytes
        );
        let write = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'").unwrap();
        assert_eq!(write.exit_code, 0, "{write:?}");
        assert_eq!(
            &run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/records.db",
                &Default::default()
            ))
            .unwrap()[56..60],
            &bytes[56..60]
        );
        let read = shell
            .exec("sqlite3 /records.db 'SELECT n FROM original; SELECT note FROM separate;'")
            .unwrap();
        assert_eq!(read.exit_code, 0, "{read:?}");
        assert_eq!(read.stdout, "café漢字😀\n7\n");
    }
}
