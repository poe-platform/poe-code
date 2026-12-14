use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sqlite_primary_key_desc_survives_unrelated_write_after_reopening() {
    let bytes = include_bytes!("../fixtures/sqlite-primary-key-desc.db");
    let vfs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &vfs.fuse(),
        b"/records.db",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
        },
    );
    let result = shell
        .exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "");
    let rows = shell.exec("sqlite3 /records.db 'SELECT rowid,k,a FROM t ORDER BY rowid; SELECT rowid,k,a FROM sparse ORDER BY rowid; SELECT note FROM separate;'").unwrap();
    assert_eq!(rows.exit_code, 0, "{rows:?}");
    assert_eq!(rows.stderr, "");
    assert_eq!(
        rows.stdout,
        "1|20|one\n2|10|two\n-7|30|negative\n42||null\n99||last\n7\n"
    );
}

#[test]
fn sqlite_inline_primary_key_sort_order_controls_rowid_aliasing() {
    for (definition, expected) in [
        ("INTEGER PRIMARY KEY DESC", "1|20|one\n2|10|two\n"),
        (
            "integer constraint pk primary key\n\tDeSc",
            "1|20|one\n2|10|two\n",
        ),
        ("INTEGER PRIMARY KEY", "10|10|two\n20|20|one\n"),
        ("INTEGER PRIMARY KEY ASC", "10|10|two\n20|20|one\n"),
        (
            "INTEGER PRIMARY KEY DEFAULT 'DESC'",
            "10|10|two\n20|20|one\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "sqlite3 /records.db",
                ExecOptions {
                    stdin: Some(format!(
                        "CREATE TABLE t(a TEXT,k {definition}); INSERT INTO t VALUES('one',20),('two',10); SELECT rowid,k,a FROM t ORDER BY rowid;"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{definition}");
        let result = shell
            .exec("sqlite3 /records.db 'SELECT rowid,k,a FROM t ORDER BY rowid;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{definition}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{definition}");
    }
}
