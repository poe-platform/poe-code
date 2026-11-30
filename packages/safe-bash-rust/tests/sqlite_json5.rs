use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_json5_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/json5-cases.json"),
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
        let command = "sqlite3 :memory:";
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(string(item.get("sql").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(item.get("stdout").unwrap());
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
            failures.push(format!(
                "{} on {:?}: {result:?}, expected {expected:?}",
                command,
                string(item.get("sql").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn malformed_json5_errors_and_nesting_is_bounded() {
    std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(|| {
            let (mut shell, _) = Shell::with_memory_fs();
            for function in ["json", "json_extract", "json_set", "json_patch"] {
                let args = match function {
                    "json_extract" => ",'$.a'",
                    "json_set" => ",'$.a',1",
                    "json_patch" => ",'{}'",
                    _ => "",
                };
                let result = shell
                    .exec_with_options(
                        "sqlite3 :memory:",
                        ExecOptions {
                            stdin: Some(format!("SELECT {function}('{{a:}}'{args});")),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_ne!(result.exit_code, 0, "{function}: {result:?}");
                assert!(result.stderr.contains("malformed JSON"), "{result:?}");
            }
            for depth in [1000, 1001] {
                let doc = format!("{}0{}", "[".repeat(depth), "]".repeat(depth));
                let result = shell
                    .exec_with_options(
                        "sqlite3 :memory:",
                        ExecOptions {
                            stdin: Some(format!("SELECT json_valid('{doc}',2);")),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, if depth == 1000 { "1\n" } else { "0\n" });
                assert!(!result.used_typescript_bridge);
            }
        })
        .unwrap()
        .join()
        .unwrap();
}
