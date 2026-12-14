use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_regex_flags_match_native_exit_status_and_diagnostics() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/regex-flag-cases.json"),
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
fn jq_preserves_explicit_case_insensitive_regex_flags() {
    let (mut shell, _) = Shell::with_memory_fs();
    // Native jq-1.7 accepts i for both functions.
    for expression in [
        r#"match("a";"i") | .string"#,
        r#"capture("(?<x>a)";"i") | .x"#,
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -r '{expression}'"),
                ExecOptions {
                    stdin: Some("\"A\"\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, "A\n".into(), String::new())
        );
        assert!(!result.used_typescript_bridge);
    }
}
