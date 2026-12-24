use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

#[test]
fn sqlite_rtree_rejects_storage_name_collisions() {
    for suffix in ["node", "rowid", "parent"] {
        for sql in [
            format!("CREATE TABLE t_{suffix}(value); CREATE VIRTUAL TABLE t USING rtree(id,a,b);"),
            format!("CREATE VIRTUAL TABLE t USING rtree(id,a,b); CREATE TABLE t_{suffix}(value);"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&format!("sqlite3 :memory: '{sql}'")).unwrap();
            assert_ne!(result.exit_code, 0);
            assert!(result.stderr.contains("already exists"), "{result:?}");
        }
    }
}

#[test]
fn sqlite_rtree_accounts_for_memory_and_work() {
    use safe_bash_rust::{
        ExecutionBudget, MemoryVfs, ShellLimits, commands::structured::try_run_structured_command,
    };
    for (memory, work, expected) in [
        (128, 10000, "Memory budget"),
        (1 << 20, 1, "maxLoopIterations"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_loop_iterations: work,
                ..Default::default()
            },
            None,
        );
        let fs = MemoryVfs::new();
        let result = try_run_structured_command(
            "sqlite3",
            &[
                ":memory:".into(),
                "CREATE VIRTUAL TABLE t USING rtree(id,a,b); INSERT INTO t VALUES(1,0,1),(2,2,3);"
                    .into(),
            ],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
    }
}

#[test]
fn sqlite_rtree_reads_recorded_upstream_database() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/rtree.db",
        include_bytes!("../../safe-bash-command-sqlite3/tests/fixtures/sqlite-rtree.db"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /rtree.db 'SELECT count(*),sum(id) FROM t; SELECT id FROM t WHERE x1<=75 AND x2>=75 ORDER BY id; INSERT INTO t VALUES(121,121,122,-121,-120);'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "120|7260\n74\n75\n");
    assert!(!result.used_typescript_bridge);
    let result = shell
        .exec("sqlite3 /rtree.db 'SELECT count(*) FROM t;'")
        .unwrap();
    assert_eq!(result.stdout, "121\n", "{result:?}");
}

#[test]
fn sqlite_rtree_recorded_expectations() {
    let cases: serde_json::Value = serde_json::from_str(include_str!(
        "../../safe-bash-command-sqlite3/tests/fixtures/sqlite-rtree.json"
    ))
    .unwrap();
    for case in cases.as_array().unwrap() {
        let (mut shell, _) = Shell::with_memory_fs();
        let sql = case["sql"].as_str().unwrap().replace('\'', "'\\''");
        let result = shell.exec(&format!("sqlite3 :memory: '{sql}'")).unwrap();
        assert!(!result.used_typescript_bridge);
        if case["exitCode"] == 0 {
            assert_eq!(result.exit_code, 0, "{case}: {result:?}");
            assert_eq!(result.stdout, case["stdout"].as_str().unwrap(), "{case}");
            assert_eq!(result.stderr, "");
        } else {
            assert_ne!(result.exit_code, 0, "{case}: {result:?}");
            assert!(
                result.stderr.contains("constraint failed"),
                "{case}: {result:?}"
            );
        }
    }
}

#[test]
fn sqlite_rtree_multi_node_persistence() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("sqlite3 /rtree.db 'CREATE VIRTUAL TABLE t USING rtree(id,a,b); WITH RECURSIVE c(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM c WHERE n<120) INSERT INTO t SELECT n,n,n+1 FROM c;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("sqlite3 /rtree.db 'SELECT count(*),sum(id) FROM t; SELECT id FROM t WHERE a<=75 AND b>=75 ORDER BY id;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "120|7260\n74\n75\n");
    assert!(!result.used_typescript_bridge);
}

// Recorded SQLite 3.45.0 expectations with optional SQLITE_ENABLE_RTREE enabled.
#[test]
fn sqlite_rtree_overlap_and_persistence() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (sql, stdout) in [
        (
            "CREATE VIRTUAL TABLE t USING rtree(id,x1,x2,y1,y2); INSERT INTO t VALUES(1,0,2,0,2); SELECT id FROM t WHERE x1<=1 AND x2>=1;",
            "1\n",
        ),
        ("SELECT * FROM t;", "1|0.0|2.0|0.0|2.0\n"),
        (
            "UPDATE t SET x2=3 WHERE id=1; INSERT INTO t VALUES(2,5,6,5,6); DELETE FROM t WHERE id=2; SELECT id FROM t WHERE x2>=3;",
            "1\n",
        ),
    ] {
        let result = shell.exec(&format!("sqlite3 /rtree.db '{sql}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, stdout);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
