use safe_bash_rust::Shell;

#[test]
fn sqlite_open_preserves_committed_rows_in_both_files() {
    for begin in ["BEGIN", "SAVEPOINT s"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 first.db <<'SQL'\nCREATE TABLE t(v); INSERT INTO t VALUES(1); {begin}; INSERT INTO t VALUES(2);\n.open second.db\nCREATE TABLE u(v); INSERT INTO u VALUES(3);\n.open first.db\nSELECT v FROM t;\nSQL\nsqlite3 first.db 'SELECT v FROM t;'\nsqlite3 second.db 'SELECT v FROM u;'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "1\n1\n3\n", "{begin}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sqlite_open_resets_memory_and_readonly_connections() {
    for (input, expected, error) in [
        ("CREATE TABLE old(n);\n.open :memory:\n.tables\n", "", false),
        ("CREATE TABLE t(v); INSERT INTO t VALUES(1);\n.open --readonly first.db\nINSERT INTO t VALUES(2);\n.open second.db\nCREATE TABLE u(v); INSERT INTO u VALUES(3); SELECT v FROM u;\n", "3\n", true),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 first.db <<'SQL'\n{input}SQL")).unwrap();
        assert_eq!(result.exit_code, i32::from(error), "{result:?}");
        assert_eq!(result.stdout, expected);
        if error {
            assert_eq!(result.stderr, "Error: attempt to write a readonly database\n");
            assert_eq!(shell.exec("sqlite3 first.db 'SELECT v FROM t;'").unwrap().stdout, "1\n");
            assert_eq!(shell.exec("sqlite3 second.db 'SELECT v FROM u;'").unwrap().stdout, "3\n");
        } else {
            assert_eq!(result.stderr, "");
            assert_eq!(shell.exec("sqlite3 first.db .tables").unwrap().stdout, "old\n");
        }
    }
}

#[test]
fn sqlite_open_validates_options_and_replaces_new_targets() {
    for (command, expected, error) in [
        (".open --new first.db", "", false),
        (".open -new first.db", "", false),
        (".open --nonsense second.db", "old\n", true),
        (".open ---new first.db", "old\n", true),
        (".open second.db ignored.db", "old\n", true),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 first.db <<'SQL'\nCREATE TABLE old(n);\n{command}\n.tables\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, i32::from(error), "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(
            shell.exec("sqlite3 first.db .tables").unwrap().stdout,
            expected
        );
    }
}

#[test]
fn sqlite_open_failures_use_a_fresh_memory_database() {
    for target in ["--readonly missing.db", "missing/new.db"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 first.db <<'SQL'\nCREATE TABLE old(n);\n.open {target}\n.tables\nCREATE TABLE after(n);\n.tables\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "after\n");
        assert!(
            result
                .stderr
                .contains("Notice: using substitute in-memory database"),
            "{result:?}"
        );
        assert_eq!(
            shell.exec("sqlite3 first.db .tables").unwrap().stdout,
            "old\n"
        );
    }
}

#[test]
fn sqlite_open_keeps_corrupt_files_and_allows_recovery() {
    for query in ["", "CREATE TABLE overwritten(n);\n.tables\n"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf 'not a database' > bad.db\nsqlite3 first.db <<'SQL'\nCREATE TABLE old(n);\n.open bad.db\n{query}.open :memory:\nSELECT 2;\nSQL")).unwrap();
        assert_eq!(result.exit_code, i32::from(!query.is_empty()), "{result:?}");
        assert_eq!(result.stdout, "2\n");
        assert_eq!(shell.exec("cat bad.db").unwrap().stdout, "not a database");
        assert_eq!(
            shell.exec("sqlite3 first.db .tables").unwrap().stdout,
            "old\n"
        );
    }
}

#[test]
fn sqlite_open_without_name_uses_temporary_database() {
    for command in [".open", ".open \"\""] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 first.db <<'SQL'\nCREATE TABLE old(n);\n{command}\n.show\n.tables\nSQL"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.ends_with("    filename: \n"), "{result:?}");
    }
}

#[test]
fn sqlite_open_new_cannot_remove_directories() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("mkdir directory\nsqlite3 first.db <<'SQL'\n.open --new directory\nCREATE TABLE after(n);\n.tables\nSQL").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "after\n");
    assert!(result
        .stderr
        .contains("using substitute in-memory database"));
    assert_eq!(shell.exec("test -d directory").unwrap().exit_code, 0);
}
