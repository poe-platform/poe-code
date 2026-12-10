use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_preserves_text_report_when_opened_as_database() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell.exec_with_options(
        "printf 'annual report\\n' > db\nsqlite3 db 'CREATE TABLE t(n); INSERT INTO t VALUES(5);'\nprintf 'write=%s\\n' \"$?\"\nhead -c 13 db | od -An -tx1",
        ExecOptions {
            cwd: Some("/".into()),
            env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
            ..Default::default()
        },
    ).unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(
        result.stdout,
        "write=26\n 61 6e 6e 75 61 6c 20 72 65 70 6f 72 74\n"
    );
    assert_eq!(
        result.stderr,
        "Error: in prepare, file is not a database (26)\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        b"annual report\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn sqlite_rejects_invalid_databases_without_changing_bytes() {
    for original in [
        b"annual report\n".as_slice(),
        b"SQLite format 3\0",
        b"\0\xff",
        b"[]",
        b" ",
    ] {
        for command in [
            "sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(5);'",
            "sqlite3 /db 'SELECT * FROM sqlite_master;'",
            "sqlite3 -readonly /db 'SELECT * FROM sqlite_master;'",
            "sqlite3 /db '.tables'",
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/db",
                original,
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 26, "{command}: {result:?}");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
                original,
                "{command}"
            );
            assert!(result.stderr.contains("file is not a database"));
            assert_eq!(result.stdout, "");
        }
    }
}

#[test]
fn sqlite_creates_new_and_empty_databases_and_reopens_valid_databases() {
    for existing in [false, true] {
        let (mut shell, fs) = Shell::with_memory_fs();
        if existing {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/db",
                b"",
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell
            .exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(5);'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        let result = shell
            .exec("sqlite3 /db 'INSERT INTO t VALUES(6); SELECT n FROM t ORDER BY n;'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, "5\n6\n");
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default()))
                .unwrap()
                .starts_with(b"SQLite format 3\0")
        );
    }
}

#[test]
fn sqlite_restore_rejects_text_without_changing_source_or_database() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec("sqlite3 /db 'CREATE TABLE t(n); INSERT INTO t VALUES(5);'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let database =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/report",
        b"annual report\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /db '.restore /report'").unwrap();
    assert_eq!(result.exit_code, 26, "{result:?}");
    assert!(result.stderr.contains("file is not a database"));
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        database
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/report", &Default::default())).unwrap(),
        b"annual report\n"
    );
}

#[test]
fn csvsql_rejects_text_database_without_changing_original_bytes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/db",
        b"annual report\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("printf 'n\\n5\\n' | csvsql --db sqlite:////db --insert --tables t")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("file is not a database"));
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
        b"annual report\n"
    );
}
