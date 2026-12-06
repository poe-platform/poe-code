use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn strtonum_matches_gnu_awk() {
    let Value::Array(cases) = json::parse(include_bytes!("../../safe-bash-command-awk/tests/strtonum.json"), Default::default()).unwrap() else { panic!("cases"); };
    let mut failures = Vec::new();
    for case in cases {
        let text = |key| {
            let Some(Value::String(value)) = case.get(key) else { panic!("{key}"); };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let source = format!("awk '{}'", text("program").replace('\'', "'\\''"));
        let result = shell.exec_with_options(&source, ExecOptions { stdin: Some(text("stdin")), ..Default::default() }).unwrap();
        if (result.exit_code, result.stdout.as_str(), result.stderr.as_str()) != (0, text("stdout").as_str(), "") {
            failures.push(format!("{}: {result:?}", text("name")));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
