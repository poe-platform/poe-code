use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_csv_uses_configured_separators_and_native_quoting() {
    for (setup, sql, expected) in [
        (
            ".mode csv\n.separator | !\n",
            "SELECT 'a|b','x,y';",
            "\"a|b\"|x,y!",
        ),
        (
            ".mode csv\n.separator \"::\" \"END\"\n.headers on\n",
            "SELECT 'a::b' AS \"a::b\",'x,y' AS \"x,y\",'a:b' AS \"a:b\";",
            "\"a::b\"::x,y::a:bEND\"a::b\"::x,y::a:bEND",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n",
            "SELECT 'a b','',NULL,'a!b';",
            "\"a b\"|\"\"||a!b!",
        ),
        (
            ".mode csv\n.separator \"|\"\n",
            "SELECT 'a'||char(10)||'b','x';",
            "\"a\nb\"|x\r\n",
        ),
        (
            ".mode csv\n.separator \"\" \"\"\n",
            "SELECT 'ab','x,y';",
            "\"ab\"\"x,y\"",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n",
            "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y') RETURNING *;",
            "\"a|b\"|x,y!",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n",
            "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y'); UPDATE t SET b='' RETURNING *;",
            "\"a|b\"|\"\"!",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n",
            "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b',NULL); DELETE FROM t RETURNING *;",
            "\"a|b\"|!",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n.headers on\n",
            "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y') RETURNING *;",
            "a|b!\"a|b\"|x,y!",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n.headers on\n",
            "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b','x,y'); UPDATE t SET b='' RETURNING *;",
            "a|b!\"a|b\"|\"\"!",
        ),
        (
            ".mode csv\n.separator \"|\" \"!\"\n.headers on\n",
            "CREATE TABLE t(a,b); INSERT INTO t VALUES('a|b',NULL); DELETE FROM t RETURNING *;",
            "a|b!\"a|b\"|!",
        ),
    ] {
        for output in ["", ".once /result.csv\n", ".output /result.csv\n"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.sql",
                format!("{setup}{output}{sql}\n").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            if output.is_empty() {
                assert_eq!(result.stdout, expected, "{setup}{sql}");
            } else {
                assert_eq!(result.stdout, "");
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/result.csv",
                        &Default::default()
                    ))
                    .unwrap(),
                    expected.as_bytes()
                );
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}
