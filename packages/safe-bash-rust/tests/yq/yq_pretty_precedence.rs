use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn pretty_style_obeys_expression_precedence_and_node_identity() {
    // Byte expectations verified against Mike yq 4.53.3, shared with TypeScript.
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/pretty-precedence-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases must be an array")
    };
    let string = |value: &Value| {
        let Value::String(value) = value else {
            panic!("expected string")
        };
        String::from_utf16(value).unwrap()
    };
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("expected args")
        };
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let input = string(case.get("input").unwrap());
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(
            result.stdout,
            string(case.get("stdout").unwrap()),
            "{command} on {input}"
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
