use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn col_line_count_whitespace_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-col/src/line-whitespace-cases.json"),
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
        let value = string("value");
        for args in [
            format!("-l '{value}'"),
            format!("'-l{value}'"),
            format!("'--lines={value}'"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("col {args}"),
                    ExecOptions {
                        stdin: Some("x\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, code, "{}: {result:?}", string("name"));
            assert_eq!(result.stdout, string("stdout"), "{}", string("name"));
            if code == 0 {
                assert_eq!(result.stderr, "");
            } else {
                assert!(result.stderr.starts_with("col: bad -l argument"));
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}
