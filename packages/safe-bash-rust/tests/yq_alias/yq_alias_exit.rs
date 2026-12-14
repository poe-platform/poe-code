use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn yq_alias_exit_status_matches_native_output_formats() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/alias-exit-cases.json"),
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
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let command = args
            .iter()
            .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ");
        let Value::Array(expected) = case.get("expected").unwrap() else {
            panic!("expected")
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "yq {command} <<'YAML'\n{}YAML",
                string(case.get("input").unwrap())
            ))
            .unwrap();
        assert_eq!(
            Value::Number(f64::from(result.exit_code)),
            expected[0],
            "{command}: {result:?}"
        );
        assert_eq!(result.stdout, string(&expected[1]), "{command}");
        assert_eq!(result.stderr, string(&expected[2]), "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
