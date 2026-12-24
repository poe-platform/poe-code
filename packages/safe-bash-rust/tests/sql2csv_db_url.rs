use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sql2csv_empty_sqlite_url_uses_memory() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let before = fs.export_entries().unwrap();
    // Recorded csvkit 2.2.0 expectation; no reference process runs in tests.
    let result = shell
        .exec("sql2csv --db sqlite:// --query \"SELECT 2 AS n, 'hi' AS s\"")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "n,s\n2,hi\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    let created = shell
        .exec("sql2csv --db sqlite:// --query 'CREATE TABLE transient(n);'")
        .unwrap();
    assert_eq!(created.exit_code, 0, "{created:?}");
    let reopened = shell
        .exec("sql2csv --db sqlite:// --query 'SELECT count(*) AS n FROM sqlite_master;'")
        .unwrap();
    assert_eq!(reopened.exit_code, 0, "{reopened:?}");
    assert_eq!(reopened.stdout, "n\n0\n");
    assert_eq!(reopened.stderr, "");
    assert!(!reopened.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn sql2csv_file_urls_stay_in_the_virtual_filesystem() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p /workspace; cd /workspace; sqlite3 relative.db 'CREATE TABLE t(n); INSERT INTO t VALUES(7);'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for url in ["sqlite:///relative.db", "sqlite:////workspace/relative.db"] {
        let result = shell
            .exec(&format!("sql2csv --db {url} --query 'SELECT n FROM t;'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{url}: {result:?}");
        assert_eq!(result.stdout, "n\n7\n", "{url}");
        assert_eq!(result.stderr, "", "{url}");
        assert!(!result.used_typescript_bridge);
    }
    let invalid = shell
        .exec("sql2csv --db sqlite:////workspace/relative.db/child --query 'SELECT 1;'")
        .unwrap();
    assert_eq!(invalid.exit_code, 1, "{invalid:?}");
    assert_eq!(invalid.stdout, "");
    assert!(invalid.stderr.contains("unable to open database"));
    assert!(!invalid.used_typescript_bridge);
}
