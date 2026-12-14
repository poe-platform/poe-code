use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_sub_replacement_unicode_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/sub-replacement-unicode-cases.json"),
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
