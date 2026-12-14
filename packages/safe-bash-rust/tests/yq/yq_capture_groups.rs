use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_preserves_all_capture_groups() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/capture-group-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| format!("'{}'", text(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(text(case.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let label = text(case.get("name").unwrap());
        assert_eq!(result.exit_code, 0, "{label}: {result:?}");
        assert_eq!(result.stdout, text(case.get("stdout").unwrap()), "{label}");
        assert_eq!(result.stderr, text(case.get("stderr").unwrap()), "{label}");
        assert!(!result.used_typescript_bridge, "{label}");
    }
}

#[test]
fn jq_capture_still_omits_unnamed_groups() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (expression, expected) in [
        (r#"capture("(a)(b)")"#, "{}\n"),
        (r#"capture("(a)(?<last>b)")"#, "{\"last\":\"b\"}\n"),
        (r#"sub("(a)(?<last>b)"; .last)"#, "\"b\"\n"),
    ] {
        let result = shell
            .exec(&format!("printf '\"ab\"' | jq -c '{expression}'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected, "{expression}");
        assert_eq!(result.stderr, "", "{expression}");
        assert!(!result.used_typescript_bridge);
    }
}
