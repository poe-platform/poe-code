use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn row_value_update_persists_simultaneous_values() {
    for (assignment, expected) in [
        ("(a,b)=(b,a)", "3|2\n"),
        ("a=b,b=a", "3|2\n"),
        ("(\"A\",b)=(b+1,(a+2)*3)", "4|12\n"),
        ("(a,b)=(NULL,coalesce(NULL,a))", "|2\n"),
        ("(a,b)=(b,a),a=a+10", "12|2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "sqlite3 db 'CREATE TABLE t(id INTEGER PRIMARY KEY,a INT,b INT); INSERT INTO t VALUES(1,2,3);' || exit $?\n\
                     sqlite3 db 'UPDATE t SET {assignment};'\n\
                     printf 'operation=%s\\n' \"$?\"\n\
                     sqlite3 db 'SELECT a,b FROM t;'"
                ),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{assignment}: {result:?}");
        assert_eq!(result.stderr, "", "{assignment}");
        assert_eq!(
            result.stdout,
            format!("operation=0\n{expected}"),
            "{assignment}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn row_value_update_filters_rows_returns_values_and_fires_column_triggers() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(id INTEGER PRIMARY KEY,a,b); INSERT INTO t VALUES(1,2,3),(2,4,5); CREATE TABLE audit(a,b); CREATE TRIGGER changed AFTER UPDATE OF b ON t BEGIN INSERT INTO audit VALUES(NEW.a,NEW.b); END;'").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec("sqlite3 /db 'UPDATE t SET (a,b)=(b,a) WHERE id=1 RETURNING a,b;'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "3|2\n");
    assert_eq!(result.stderr, "");
    let stored = shell
        .exec("sqlite3 /db 'SELECT a,b FROM t ORDER BY id; SELECT a,b FROM audit;'")
        .unwrap();
    assert_eq!(stored.exit_code, 0, "{stored:?}");
    assert_eq!(stored.stdout, "3|2\n4|5\n3|2\n");
}

#[test]
fn row_value_update_works_through_ctes_sources_and_trigger_bodies() {
    for update in [
        "WITH source(x) AS (VALUES(1)) UPDATE t SET (a,b)=(b,a)",
        "UPDATE t SET (a,b)=(b+source.n,a) FROM source",
        "CREATE TRIGGER swap AFTER INSERT ON source BEGIN UPDATE t SET (a,b)=(b,a); END; INSERT INTO source VALUES(0)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell.exec("sqlite3 /db 'CREATE TABLE t(a,b); INSERT INTO t VALUES(2,3); CREATE TABLE source(n); INSERT INTO source VALUES(0);'").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sqlite3 /db '{update};'")).unwrap();
        assert_eq!(result.exit_code, 0, "{update}: {result:?}");
        assert_eq!(result.stderr, "", "{update}");
        let stored = shell.exec("sqlite3 /db 'SELECT a,b FROM t;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "3|2\n", "{update}");
    }
}

#[test]
fn invalid_row_value_update_leaves_persisted_rows_unchanged() {
    for assignment in [
        "(a,b)=(7,8,9)",
        "(a,b)=(7)",
        "(a,missing)=(7,8)",
        "(a,b)=(7,NULL)",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let setup = shell
            .exec("sqlite3 /db 'CREATE TABLE t(a,b NOT NULL); INSERT INTO t VALUES(2,3);'")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!("sqlite3 /db 'UPDATE t SET {assignment};'"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{assignment}: {result:?}");
        assert!(!result.stderr.is_empty(), "{assignment}");
        let stored = shell.exec("sqlite3 /db 'SELECT a,b FROM t;'").unwrap();
        assert_eq!(stored.exit_code, 0, "{stored:?}");
        assert_eq!(stored.stdout, "2|3\n", "{assignment}");
    }
}
