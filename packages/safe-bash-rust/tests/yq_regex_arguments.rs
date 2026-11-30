use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_regex_arguments_match_native_exit_status_and_diagnostics() {
    let fixture = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/regex-argument-cases.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!("cases array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let (mut shell, _) = Shell::with_memory_fs();
    for item in cases {
        let Value::Array(args) = item.get("args").unwrap() else {
            panic!("args array")
        };
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string(item.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let Value::Number(code) = item.get("exitCode").unwrap() else {
            panic!("exit code")
        };
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (
                code.to_string().parse::<i32>().unwrap(),
                string(item.get("stdout").unwrap()),
                string(item.get("stderr").unwrap()),
            ),
            "{}",
            string(item.get("name").unwrap())
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_keeps_string_only_regex_arguments() {
    let (mut shell, _) = Shell::with_memory_fs();
    for expression in [r#"match({})"#, r#"capture(12)"#, r#"match("a"; {})"#] {
        let result = shell
            .exec_with_options(
                &format!("jq '{expression}'"),
                ExecOptions {
                    stdin: Some("\"aaa\"\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("not a string"),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}
