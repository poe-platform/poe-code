use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn stdbuf_mode_whitespace_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-stdbuf/src/mode-whitespace-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for case in cases {
        let string = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let Value::Number(code) = case.get("exitCode").unwrap() else {
            panic!("number")
        };
        let code = code.to_string().parse::<i32>().unwrap();
        let Value::Bool(line_buffer_error) = case.get("lineBufferError").unwrap() else {
            panic!("bool")
        };
        let value = string("value");
        let stream = string("stream");
        let long = match stream.as_str() {
            "i" => "input",
            "o" => "output",
            _ => "error",
        };
        for args in [
            format!("-{stream} '{value}'"),
            format!("'--{long}={value}'"),
        ] {
            let script = format!("stdbuf {args} printf child");
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, code, "{script}: {result:?}");
            assert_eq!(result.stdout, string("stdout"), "{script}");
            assert_eq!(
                result
                    .stderr
                    .contains("line buffering stdin is meaningless"),
                *line_buffer_error,
                "{script}"
            );
            if code == 0 {
                assert_eq!(result.stderr, "", "{script}");
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}
