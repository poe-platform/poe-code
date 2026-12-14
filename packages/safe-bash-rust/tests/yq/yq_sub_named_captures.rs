use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_sub_capture_names_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/sub-named-capture-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for item in cases {
        let string = |key| {
            let Value::String(value) = item.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let Value::Number(code) = item.get("exitCode").unwrap() else {
            panic!("number")
        };
        let code = code.to_string().parse::<i32>().unwrap();
        let command = format!("yq -o=json -I=0 '{}'", string("expression"));
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string("input")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{}: {result:?}", string("name"));
        assert_eq!(result.stdout, string("stdout"), "{}", string("name"));
        assert_eq!(
            result.stderr.starts_with("Error: "),
            code != 0,
            "{}",
            string("name")
        );
        assert!(!result.used_typescript_bridge);
    }
}
