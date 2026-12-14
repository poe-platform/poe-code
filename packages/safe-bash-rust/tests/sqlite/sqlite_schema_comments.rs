use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_schema_comments_survive_binary_reopen() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec_with_options(
            "sqlite3 comments.db",
            ExecOptions {
                stdin: Some(
                    r#"CREATE TABLE t(n INTEGER /* table; comment */);
CREATE TABLE audit(n);
CREATE UNIQUE INDEX idx ON t(n /* index */);
CREATE VIEW v /* view header */ AS SELECT /* query */ n FROM t;
CREATE TRIGGER tr AFTER INSERT ON t BEGIN /* body; comment */ INSERT INTO audit VALUES(NEW.n); END;
INSERT INTO t VALUES(7);
"#
                    .into(),
                ),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell.exec_with_options("sqlite3 comments.db", ExecOptions {
        stdin: Some(r#"INSERT INTO t VALUES(9); SELECT n FROM v ORDER BY n; SELECT n FROM audit ORDER BY n;
.schema
"#.into()), ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        r#"7
9
7
9
CREATE TABLE t(n INTEGER /* table; comment */);
CREATE TABLE audit(n);
CREATE UNIQUE INDEX idx ON t(n /* index */);
CREATE VIEW v /* view header */ AS SELECT /* query */ n FROM t
/* v(n) */;
CREATE TRIGGER tr AFTER INSERT ON t BEGIN /* body; comment */ INSERT INTO audit VALUES(NEW.n); END;
"#
    );
    assert!(!result.used_typescript_bridge);
}
