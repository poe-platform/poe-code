use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn yq_explode_preserves_document_prefixes() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/explode-document-cases.json"),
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
    let mut failures = Vec::new();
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
        if let Some(env) = case.get("env").and_then(|env| env.get("YQ_PARITY_VALUE")) {
            shell
                .exec(&format!(
                    "export YQ_PARITY_VALUE='{}'",
                    string(env).replace('\'', "'\\''")
                ))
                .unwrap();
        }
        let result = shell
            .exec(&format!(
                "yq {command} <<'YAML'\n{}YAML",
                string(case.get("input").unwrap())
            ))
            .unwrap();
        if Value::Number(f64::from(result.exit_code)) != expected[0]
            || result.stdout != string(&expected[1])
            || result.stderr != string(&expected[2])
        {
            failures.push(format!(
                "{command} on {}: {result:?}; expected {expected:?}",
                string(case.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
