use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn legacy_json_databases_remain_readable() {
    for bytes in [b"{}".as_slice(), b"SQLite format 3\0{}"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/db",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 db 'SELECT 5;'").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "5\n");
        assert_eq!(result.stderr, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/db", &Default::default())).unwrap(),
            bytes
        );
    }
}

#[test]
fn directory_database_is_rejected_before_executing_sql() {
    for sql in ["CREATE TABLE t(n); INSERT INTO t VALUES(9);", "SELECT 1;"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("mkdir directory").unwrap();
        let result = shell.exec(&format!("sqlite3 directory '{sql}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.contains("unable to open database"),
            "{result:?}"
        );
        assert!(
            stat_fuse_path(&fs.fuse(), b"/directory", &Default::default())
                .is_ok_and(|stat| stat.metadata.kind == safe_bash_rust::VfsEntryKind::Directory)
        );
    }
}

#[test]
fn failed_database_persistence_returns_an_error() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/parent",
        b"keep",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("sqlite3 /parent/db 'CREATE TABLE t(n); INSERT INTO t VALUES(9);'")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(!result.stderr.is_empty(), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/parent", &Default::default())).unwrap(),
        b"keep"
    );
}

#[test]
fn database_writes_remain_persistent() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("sqlite3 db 'CREATE TABLE t(n); INSERT INTO t VALUES(9);'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("sqlite3 db 'SELECT n FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "9\n");
    assert_eq!(result.stderr, "");
}
