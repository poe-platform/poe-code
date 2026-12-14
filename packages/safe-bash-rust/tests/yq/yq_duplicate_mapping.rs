use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_duplicate_mapping_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/duplicate-mapping-cases.json"),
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
            "yq {}",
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
            failures.push(format!("{}: {result:?}, expected {expected:?}", command));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn duplicate_mapping_fix_preserves_jq_and_sql_lookup() {
    let (mut shell, _) = Shell::with_memory_fs();
    let jq = shell
        .exec_with_options(
            "jq -c .",
            ExecOptions {
                stdin: Some(r#"{"a":1,"a":2}"#.into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (jq.exit_code, jq.stdout.as_str(), jq.stderr.as_str()),
        (0, "{\"a\":2}\n", "")
    );
    let sql = shell
        .exec("sqlite3 :memory: \"select json_extract('{\\\"a\\\":1,\\\"a\\\":2}', '$.a');\"")
        .unwrap();
    assert_eq!(
        (sql.exit_code, sql.stdout.as_str(), sql.stderr.as_str()),
        (0, "1\n", "")
    );
    assert!(!jq.used_typescript_bridge && !sql.used_typescript_bridge);
}
