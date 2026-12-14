use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_unary_not_token_boundaries() {
    let mut failures = Vec::new();
    for separator in ["", " ", "\t", "\n"] {
        for (sql, expected) in [
            (
                "SELECT NOT@(0), not@(1), NOT@(NULL), NOT@(NOT@(0));",
                "1|0||0\n",
            ),
            ("SELECT NOT@(0)=2, NOT@(1) OR 1, NOT@(0) AND 0;", "1|1|0\n"),
            ("SELECT x FROM t WHERE NOT@(x) ORDER BY x;", "0\n"),
            (
                "SELECT x FROM t WHERE NOT@(x IS NULL) ORDER BY x;",
                "0\n1\n",
            ),
            (
                "SELECT NOT@(sum(x)), NOT@(sum(x)-1), NOT@(sum(NULL)) FROM t;",
                "0|1|\n",
            ),
            ("SELECT sum(x) FROM t HAVING NOT@(sum(x)-1);", "1\n"),
            ("SELECT sum(x) FROM t HAVING NOT@(sum(x));", ""),
            (
                "SELECT 1 NOT IN (2), 1 NOT BETWEEN 2 AND 3, NOT EXISTS(SELECT x FROM t WHERE x=2);",
                "1|1|1\n",
            ),
            (
                "SELECT x FROM t WHERE x NOT IN (1) AND x NOT BETWEEN 1 AND 2;",
                "0\n",
            ),
            (
                "SELECT 'NOT(0)', \"NOT\", notable FROM names;",
                "NOT(0)|7|8\n",
            ),
        ] {
            let sql = format!(
                "CREATE TABLE t(x); INSERT INTO t VALUES(0),(1),(NULL); \
                 CREATE TABLE names(\"NOT\", notable); INSERT INTO names VALUES(7,8); {}",
                sql.replace('@', separator)
            );
            for stdin in [false, true] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = if stdin {
                    shell.exec_with_options(
                        "sqlite3 :memory:",
                        ExecOptions {
                            stdin: Some(sql.clone()),
                            ..Default::default()
                        },
                    )
                } else {
                    shell.exec(&format!(
                        "sqlite3 :memory: '{}'",
                        sql.replace('\'', "'\\''")
                    ))
                }
                .unwrap();
                if result.exit_code != 0 || result.stdout != expected || !result.stderr.is_empty() {
                    failures.push(format!(
                        "stdin={stdin}, {sql:?}: {result:?}, expected {expected:?}"
                    ));
                }
                assert!(!result.used_typescript_bridge);
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
