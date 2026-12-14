use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn named_shell_options_share_runtime_state() {
    let Value::Array(cases) = json::parse(include_bytes!("../fixtures/named-shell-options.json"), Default::default()).unwrap() else { panic!("cases"); };
    let mut failures = Vec::new();
    for case in cases {
        let text = |key| {
            let Some(Value::String(value)) = case.get(key) else { panic!("{key}"); };
            String::from_utf16(value).unwrap()
        };
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&text("source")).unwrap();
        let Some(Value::Number(code)) = case.get("exitCode") else { panic!("exitCode"); };
        if (result.exit_code, result.stdout.as_str(), result.stderr.as_str()) != (*code as i32, text("stdout").as_str(), text("stderr").as_str()) {
            failures.push(format!("{}: {result:?}", text("name")));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
