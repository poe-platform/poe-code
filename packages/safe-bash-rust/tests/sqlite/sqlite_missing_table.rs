use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_missing_from_tables_are_errors() {
    for sql in [
        "SELECT * FROM absent;",
        "SELECT count(*) FROM absent;",
        "SELECT 1 FROM absent WHERE 0;",
        "SELECT * FROM (SELECT * FROM absent);",
        "CREATE TABLE present(x); SELECT * FROM present JOIN absent;",
        "CREATE VIEW v AS SELECT * FROM absent; SELECT * FROM v;",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: '{sql}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{sql}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "Error: no such table: absent\n", "{sql}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_bail_stops_after_a_missing_table() {
    for bail in [false, true] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = format!(
            ".bail {}\nSELECT * FROM absent;\n.print after\n",
            if bail { "on" } else { "off" }
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.sql",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, if bail { "" } else { "after\n" });
        assert_eq!(result.stderr, "Error: no such table: absent\n");
    }
}
