use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn sqlite_dump_null_matches_recorded_sql() {
    for (paid, source, expected) in [
        (
            "NULL",
            include_bytes!("../fixtures/sqlite-dump-recordings/null-single-null.db").as_slice(),
            include_str!("../fixtures/sqlite-dump-recordings/null-single-null.sql"),
        ),
        (
            "0",
            include_bytes!("../fixtures/sqlite-dump-recordings/null-single-zero.db").as_slice(),
            include_str!("../fixtures/sqlite-dump-recordings/null-single-zero.sql"),
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/db",
            source,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            },
        );
        let dump = shell.exec("sqlite3 db .dump > dump.sql").unwrap();
        assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
        assert_eq!(dump.stderr, "");
        let dump_sql = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dump.sql",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(dump_sql, expected.as_bytes(), "{paid}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            source
        );
    }
}

#[test]
fn sqlite_dump_keeps_null_distinct_from_text_numbers_and_blobs() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions::default());
    let dump = shell.exec(
        "sqlite3 :memory: <<'SQL'\nCREATE TABLE t(n,zero,empty,word,quoted,blob);\nINSERT INTO t VALUES(NULL,0,'','NULL','it''s',X'00FF');\n.dump\nSQL",
    ).unwrap();
    assert_eq!(dump.exit_code, 0, "{}", dump.stderr);
    assert_eq!(dump.stderr, "");
    assert!(!dump.stdout.contains('\0'));
    assert_eq!(
        dump.stdout,
        include_str!("../fixtures/sqlite-dump-recordings/null-distinct.sql")
    );
}
