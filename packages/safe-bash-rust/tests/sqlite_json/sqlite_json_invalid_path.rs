use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_json_invalid_path_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/sqlite-json-invalid-path.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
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
fn sqlite_invalid_json_path_update_rolls_back_persisted_rows() {
    let (mut shell, _) = Shell::with_memory_fs();
    let setup = shell.exec_with_options("sqlite3 data.db", ExecOptions {
        stdin: Some("CREATE TABLE t(doc,path); INSERT INTO t VALUES('{\"x\":1}','$.x'),('{\"x\":2}','$.');".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let failed = shell
        .exec_with_options(
            "sqlite3 data.db",
            ExecOptions {
                stdin: Some("UPDATE t SET doc=json_set(doc,path,9);".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(failed.exit_code, 1, "{failed:?}");
    assert_eq!(
        failed.stderr,
        "Runtime error near line 1: bad JSON path: '$.'\n"
    );
    assert_eq!(failed.stdout, "");
    let saved = shell.exec("sqlite3 data.db 'SELECT doc FROM t;'").unwrap();
    assert_eq!(saved.exit_code, 0, "{saved:?}");
    assert_eq!(saved.stdout, "{\"x\":1}\n{\"x\":2}\n");
}
