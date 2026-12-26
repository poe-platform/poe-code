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
fn sqlite_hex_and_cast_blob_use_database_text_encoding() {
    // Expected bytes were checked with native SQLite, including its distinct
    // numeric coercion rules: HEX(number) uses UTF-8, CAST uses the DB encoding.
    for (bytes, (text_hex, cafe_hex, number_hex, real_hex, nul_hex)) in DATABASES.iter().zip([
        (
            "636166C3A9E6BCA2E5AD97F09F9880",
            "636166C3A9",
            "3132",
            "312E35",
            "00C3A9",
        ),
        (
            "630061006600E900226F575B3DD800DE",
            "630061006600E900",
            "31003200",
            "31002E003500",
            "0000E900",
        ),
        (
            "00630061006600E96F225B57D83DDE00",
            "00630061006600E9",
            "00310032",
            "0031002E0035",
            "000000E9",
        ),
    ]) {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/records.db",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        for (sql, expected) in [
            (
                "SELECT hex(n),hex('café'),hex(CAST(n AS BLOB)),hex(CAST('café' AS BLOB)),n,length(n),typeof(n) FROM t;",
                format!("{text_hex}|{cafe_hex}|{text_hex}|{cafe_hex}|café漢字😀|7|text\n"),
            ),
            (
                "SELECT hex(12),hex(1.5),hex('12'),hex(CAST(12 AS BLOB)),hex(CAST(1.5 AS BLOB)),hex(char(0)||'é'),hex(CAST(char(0)||'é' AS BLOB));",
                format!("3132|312E35|{number_hex}|{number_hex}|{real_hex}|{nul_hex}|{nul_hex}\n"),
            ),
            (
                "SELECT hex(NULL),typeof(CAST(NULL AS BLOB)),hex(''),typeof(CAST('' AS BLOB)),hex(CAST('' AS BLOB)),hex(x'006100E9'),hex(CAST(x'006100E9' AS BLOB));",
                "|null||blob||006100E9|006100E9\n".into(),
            ),
            (
                "CREATE TABLE b(v TEXT,payload BLOB,converted BLOB); INSERT INTO b VALUES('café',x'006100E9',CAST('café' AS BLOB));",
                String::new(),
            ),
            (
                "SELECT hex(v),v,typeof(v),hex(payload),hex(CAST(payload AS BLOB)),length(payload),typeof(payload),hex(converted),typeof(converted) FROM b;",
                format!("{cafe_hex}|café|text|006100E9|006100E9|4|blob|{cafe_hex}|blob\n"),
            ),
        ] {
            let result = shell
                .exec(&format!("sqlite3 /records.db <<'SQL'\n{sql}\nSQL"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{cafe_hex}: {sql}: {result:?}");
            assert_eq!(result.stdout, expected, "{cafe_hex}: {sql}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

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
