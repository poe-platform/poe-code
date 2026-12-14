use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn sqlite_termination_stops_scripts_and_preserves_committed_writes() {
    for command in [".q", ".qu", ".qui", ".quit", ".ex", ".exi", ".exit"] {
        for (argument, code) in [
            ("", 0),
            ("7", 7),
            ("-1", 255),
            ("256", 0),
            ("abc", 0),
            ("0x10", 16),
            ("7junk", 7),
            ("1constructor", 1),
            ("\"7\"", 7),
            ("\" 7\"", 0),
            ("1K", 232),
            ("1KiB", 0),
            ("9223372036854775808", 255),
            ("-9223372036854775809", 0),
            ("0x10000000000000000", 255),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let input = format!(
                "CREATE TABLE t(x); INSERT INTO t VALUES(1); BEGIN; INSERT INTO t VALUES(9);\n{command} {argument}\nINSERT INTO t VALUES(2);\n.print after\n"
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.sql",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("sqlite3 /db < /input.sql").unwrap();
            assert_eq!(
                result.exit_code,
                if command.starts_with(".q") { 0 } else { code },
                "{command} {argument}: {result:?}"
            );
            assert_eq!(result.stdout, "", "{command} {argument}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let result = shell.exec("sqlite3 /db 'SELECT x FROM t;'").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "1\n");
        }
    }
}

#[test]
fn sqlite_exit_codes_preserve_or_override_prior_errors() {
    for (command, code) in [
        (".quit 7", 1),
        (".quit 0", 1),
        (".exit", 1),
        (".exit 0", 1),
        (".exit abc", 1),
        (".exit 7", 7),
        (".exit -1", 255),
        (".exit 256", 0),
        (".exit 4294967296", 1),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.sql",
            format!("SELECT * FROM absent;\n{command}\n.print after\n").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("sqlite3 :memory: < /input.sql").unwrap();
        assert_eq!(result.exit_code, code, "{command}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("no such table"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
