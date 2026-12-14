use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_change_counters_match_native() {
    let Value::Array(mut cases) = json::parse(
        include_bytes!("../../../safe-bash-command-sqlite3/src/change-counters-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let Value::Array(returning_cases) = json::parse(
        include_bytes!("../fixtures/sqlite-returning.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    cases.extend(returning_cases);
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for item in cases {
        let Value::Array(args) = item.get("args").unwrap() else {
            panic!("args")
        };
        let command = format!(
            "sqlite3 {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string(item.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(item.get("stdout").unwrap());
        let code = if let Some(Value::Number(code)) = item.get("exitCode") {
            code.to_string().parse::<i32>().unwrap()
        } else {
            0
        };
        let stderr = item.get("stderr").map(string).unwrap_or_default();
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!(
                "{} on {:?}: {result:?}, expected {expected:?}",
                command,
                string(item.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn sqlite_returning_does_not_publish_rows_from_failed_statements() {
    for (setup, statement) in [
        (
            "",
            "INSERT INTO t VALUES(3),(1) RETURNING x,last_insert_rowid();",
        ),
        ("", "UPDATE t SET x=x+10 RETURNING missing;"),
        ("", "DELETE FROM t RETURNING missing;"),
        (
            "CREATE TRIGGER ti AFTER INSERT ON t WHEN new.x=4 BEGIN SELECT RAISE(ABORT,'stop'); END;",
            "INSERT INTO t VALUES(3),(4) RETURNING x,last_insert_rowid();",
        ),
        (
            "CREATE TRIGGER tu AFTER UPDATE ON t WHEN old.x=2 BEGIN SELECT RAISE(ABORT,'stop'); END;",
            "UPDATE t SET x=x+10 RETURNING x,total_changes();",
        ),
        (
            "CREATE TRIGGER td AFTER DELETE ON t WHEN old.x=2 BEGIN SELECT RAISE(ABORT,'stop'); END;",
            "DELETE FROM t RETURNING x,total_changes();",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let mut run = |sql: &str| {
            shell
                .exec_with_options(
                    "sqlite3 -header -box -nullvalue NULL /test.db",
                    ExecOptions {
                        stdin: Some(sql.to_owned()),
                        ..Default::default()
                    },
                )
                .unwrap()
        };
        let result = run(&format!(
            "CREATE TABLE t(x UNIQUE); INSERT INTO t VALUES(1),(2); {setup}"
        ));
        assert_eq!(result.exit_code, 0, "{result:?}");
        let result = run(statement);
        assert_ne!(result.exit_code, 0, "{statement}: {result:?}");
        assert_eq!(result.stdout, "", "{statement}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run(".mode list\n.headers off\nSELECT x FROM t ORDER BY x;").stdout,
            "1\n2\n",
            "{statement}"
        );
    }
}
