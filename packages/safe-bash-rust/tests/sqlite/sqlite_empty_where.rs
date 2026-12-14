use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn empty_where_rejects_before_later_writes() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/empty-where-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell
        .exec("sqlite3 /test.db 'CREATE TABLE t(n); INSERT INTO t VALUES(7); CREATE TABLE e(n);'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let mut failures = Vec::new();
    for case in cases {
        let Value::String(sql) = case else {
            panic!("expected SQL")
        };
        let sql = String::from_utf16(&sql).unwrap();
        let result = shell
            .exec_with_options(
                "sqlite3 -bail /test.db",
                ExecOptions {
                    stdin: Some(format!("{sql}\nINSERT INTO t VALUES(9);")),
                    ..Default::default()
                },
            )
            .unwrap();
        let rows = shell.exec("sqlite3 /test.db 'SELECT n FROM t;'").unwrap();
        if result.exit_code != 1
            || !result.stdout.is_empty()
            || !(result.stderr.contains("syntax error")
                || result.stderr.contains("incomplete input"))
            || rows.exit_code != 0
            || rows.stdout != "7\n"
            || !rows.stderr.is_empty()
            || result.used_typescript_bridge
        {
            failures.push(format!("{sql}: {result:?}, rows: {rows:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
