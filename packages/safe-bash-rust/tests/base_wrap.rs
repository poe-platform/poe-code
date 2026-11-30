use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn base_encoding_wrap_widths_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-base-encoding-engine/src/wrap-cases.json"),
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
        let value = string(case.get("value").unwrap());
        let Value::Number(code) = case.get("exitCode").unwrap() else {
            panic!("number")
        };
        let code = code.to_string().parse::<i32>().unwrap();
        for (command, encoding) in [
            ("basenc --base64", "base64"),
            ("basenc --z85", "z85"),
            ("base32", "base32"),
            ("base64", "base64"),
        ] {
            for args in [
                format!("-w '{value}'"),
                format!("'-w{value}'"),
                format!("'--wrap={value}'"),
            ] {
                let script = format!("printf abcd | {command} {args}");
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell.exec(&script).unwrap();
                let expected_code = if code == 0 {
                    0
                } else if command.starts_with("basenc") {
                    1
                } else {
                    2
                };
                let expected = case
                    .get("outputs")
                    .unwrap()
                    .get(encoding)
                    .map(&string)
                    .unwrap_or_default();
                assert_eq!(result.exit_code, expected_code, "{script}: {result:?}");
                assert_eq!(result.stdout, expected, "{script}");
                assert_eq!(!result.stderr.is_empty(), code != 0, "{script}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
