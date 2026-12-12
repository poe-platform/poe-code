use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn database_path_errors_keep_open_status_and_preserve_files() {
    for (command, stderr) in [
        (
            "sqlite3 /parent/db 'SELECT 1;'",
            "Error: unable to open database \"/parent/db\": unable to open database file\n",
        ),
        (
            "sqlite3 /source.db '.backup /parent/db'",
            "Error: cannot open \"/parent/db\"\n",
        ),
        (
            "sqlite3 /source.db '.save /parent/db'",
            "Error: cannot open \"/parent/db\"\n",
        ),
        (
            "sqlite3 /source.db '.restore /parent/db'",
            "Error: cannot open \"/parent/db\"\n",
        ),
        (
            "printf 'id\\n8\\n' | csvsql --db sqlite:////parent/db --insert --tables invoices",
            "csvsql: unable to open database \"/parent/db\": unable to open database file\n",
        ),
        (
            "sql2csv --db sqlite:////parent/db --query 'SELECT 1;'",
            "Error: unable to open database \"/parent/db\": unable to open database file\n",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let setup = shell.exec("printf keep > /parent; sqlite3 /source.db 'CREATE TABLE invoices(id); INSERT INTO invoices VALUES(7);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let original = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/source.db",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(result.stderr, stderr, "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/parent", &Default::default())).unwrap(),
            b"keep",
            "{command}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/source.db",
                &Default::default()
            ))
            .unwrap(),
            original,
            "{command}"
        );
        let source = shell
            .exec("sqlite3 /source.db 'SELECT id FROM invoices;'")
            .unwrap();
        assert_eq!(source.exit_code, 0, "{source:?}");
        assert_eq!(source.stdout, "7\n");
    }
}

#[test]
fn dot_open_path_error_keeps_the_substitute_memory_database() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf keep > /parent; sqlite3 :memory: <<'SQL'\n.open /parent/db\nSELECT 1;\nSQL")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1\n");
    assert_eq!(
        result.stderr,
        "Error: unable to open database \"/parent/db\": unable to open database file\nNotice: using substitute in-memory database instead of \"/parent/db\"\n"
    );
    assert_eq!(shell.exec("cat /parent").unwrap().stdout, "keep");
}
