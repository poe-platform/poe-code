use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn sqlite_dump_with_quoted_table_names_matches_recorded_sql() {
    for (identifier, source, expected) in [
        (
            r#""May invoices""#,
            include_bytes!("../fixtures/sqlite-dump-recordings/quoted-space.db").as_slice(),
            include_str!("../fixtures/sqlite-dump-recordings/quoted-space.sql"),
        ),
        (
            r#""select""#,
            include_bytes!("../fixtures/sqlite-dump-recordings/quoted-keyword.db").as_slice(),
            include_str!("../fixtures/sqlite-dump-recordings/quoted-keyword.sql"),
        ),
        (
            r#""May ""invoices""""#,
            include_bytes!("../fixtures/sqlite-dump-recordings/quoted-escape.db").as_slice(),
            include_str!("../fixtures/sqlite-dump-recordings/quoted-escape.sql"),
        ),
        (
            r#""invoices""#,
            include_bytes!("../fixtures/sqlite-dump-recordings/quoted-simple.db").as_slice(),
            include_str!("../fixtures/sqlite-dump-recordings/quoted-simple.sql"),
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/source.db",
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
        let dump = shell.exec("sqlite3 source.db .dump > archive.sql").unwrap();
        assert_eq!(dump.exit_code, 0, "{identifier}: {}", dump.stderr);
        assert_eq!(dump.stderr, "");
        assert!(!dump.used_typescript_bridge);
        let dump_sql = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/archive.sql",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(dump_sql, expected.as_bytes(), "{identifier}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/source.db",
                &Default::default()
            ))
            .unwrap(),
            source
        );
    }
}
