use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_rewrite_preserves_imported_view_declarations() {
    let original = include_bytes!("../fixtures/sqlite-view-columns.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        original,
        &Default::default(),
    ))
    .unwrap();
    for statement in [
        "CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7);",
        "INSERT INTO separate VALUES(8);",
    ] {
        let result = shell
            .exec_with_options(
                "sqlite3 /records.db",
                ExecOptions {
                    stdin: Some(statement.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let rows = shell.exec("sqlite3 /records.db 'SELECT k,n FROM v; SELECT k,v FROM plain; SELECT k,v FROM t;'").unwrap();
        assert_eq!((rows.exit_code, rows.stderr.as_str()), (0, ""));
        assert_eq!(rows.stdout, "2|hi\n2|hi\n2|hi\n");
    }
    let query = shell
        .exec("sqlite3 /records.db 'SELECT k,n FROM v;'")
        .unwrap();
    assert_eq!((query.exit_code, query.stderr.as_str()), (0, ""));
    assert_eq!(query.stdout, "2|hi\n");
}

#[test]
fn sqlite_created_view_columns_survive_reopening() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("sqlite3 /records.db", ExecOptions {
        stdin: Some("CREATE TABLE t(k,v); INSERT INTO t VALUES(2,'hi'); CREATE VIEW IF NOT EXISTS v(k, n) AS SELECT k,v FROM t; SELECT k,n FROM v;".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "2|hi\n");
    let reopened = shell
        .exec("sqlite3 /records.db 'SELECT k,n FROM v;'")
        .unwrap();
    assert_eq!((reopened.exit_code, reopened.stderr.as_str()), (0, ""));
    assert_eq!(reopened.stdout, "2|hi\n");
    let schema = shell
        .exec("sqlite3 /records.db \"SELECT name,tbl_name FROM sqlite_schema WHERE type='view';\"")
        .unwrap();
    assert_eq!((schema.exit_code, schema.stderr.as_str()), (0, ""));
    assert_eq!(schema.stdout, "v|v\n");
}

#[test]
fn sqlite_quoted_view_declarations_survive_rewriting() {
    for declaration in [
        r#"CREATE VIEW "v"("k", "n") AS SELECT k,v FROM t"#,
        "CREATE VIEW [v]([k], [n]) AS SELECT k,v FROM t",
        "CREATE VIEW `v`(`k`, `n`) AS SELECT k,v FROM t",
        r#"CREATE VIEW "v"("key AS name", "n""ame") AS SELECT k,v FROM t"#,
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options("sqlite3 /records.db", ExecOptions {
            stdin: Some(format!("CREATE TABLE t(k,v); INSERT INTO t VALUES(2,'hi'); {declaration}; SELECT * FROM v;")),
            ..Default::default()
        }).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{declaration}"
        );
        assert_eq!(result.stdout, "2|hi\n", "{declaration}");
        let schema = shell
            .exec("sqlite3 /records.db \"SELECT sql FROM sqlite_schema WHERE type='view';\"")
            .unwrap();
        assert_eq!((schema.exit_code, schema.stderr.as_str()), (0, ""));
        assert_eq!(schema.stdout, format!("{declaration}\n"));
        let reopened = shell
            .exec("sqlite3 /records.db 'SELECT * FROM v;'")
            .unwrap();
        assert_eq!((reopened.exit_code, reopened.stderr.as_str()), (0, ""));
        assert_eq!(reopened.stdout, "2|hi\n", "{declaration}");
    }
}

#[test]
fn sqlite_legacy_json_view_queries_remain_readable() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/legacy.db",
        br#"{"t":{"columns":["k","v"],"rows":[["2","hi"]]},"__views__":{"v":"SELECT k,v FROM t"}}"#,
        &Default::default(),
    ))
    .unwrap();
    for _ in 0..2 {
        let result = shell.exec("sqlite3 /legacy.db 'SELECT * FROM v;'").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "2|hi\n");
    }
}

#[test]
fn sqlite_imported_quoted_and_commented_view_declarations_survive_rewriting() {
    let fixture = include_bytes!("../fixtures/sqlite-view-quoted-columns.db");
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/records.db",
        fixture,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("sqlite3 /records.db 'CREATE TABLE separate(note TEXT); INSERT INTO separate VALUES(7); CREATE VIEW created(k,n) AS SELECT k,v FROM t;'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let rows = shell
        .exec_with_options(
            "sqlite3 /records.db",
            ExecOptions {
                stdin: Some(
                    r#"SELECT k,n FROM v;
SELECT "key column", "name AS column" FROM "quoted view";
SELECT k,v FROM plain;
SELECT "a""b", `c,d` FROM escaped;
SELECT key,value FROM bracketed;
SELECT k,n FROM created;
SELECT k,n FROM commented;
SELECT typeof(note),note FROM separate;"#
                        .into(),
                ),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!((rows.exit_code, rows.stderr.as_str()), (0, ""));
    assert_eq!(
        rows.stdout,
        "2|hi\n2|hi\n2|hi\n2|hi\n2|hi\n2|hi\n2|hi\ntext|7\n"
    );
}
