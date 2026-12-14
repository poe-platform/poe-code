use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;

#[test]
fn assigned_environment_aliases_keep_source_identity() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/env-alias-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let text = |value: &Value| {
        let Value::String(s) = value else {
            panic!("string")
        };
        String::from_utf16(s).unwrap()
    };
    let quote = |s: String| format!("'{}'", s.replace('\'', "'\\''"));
    let mut failures = Vec::new();
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("args")
        };
        let env = text(case.get("env").unwrap().get("YQ_PARITY_VALUE").unwrap());
        let command = format!(
            "export YQ_PARITY_VALUE={}; yq {}",
            quote(env),
            args.iter()
                .map(|v| quote(text(v)))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&command).unwrap();
        let succeeds = text(case.get("stderr").unwrap()).is_empty();
        if (result.exit_code == 0) != succeeds
            || result.stdout != text(case.get("stdout").unwrap())
            || (succeeds && !result.stderr.is_empty())
        {
            failures.push(format!("{command}: {result:?}"));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn real_alias_cycles_still_hit_the_depth_limit() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq '.a = .'",
            safe_bash_rust::ExecOptions {
                stdin: Some("a: &a {n: 1}\nb: *a\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert!(result.stderr.contains("maxDepth"), "{result:?}");
    assert!(!result.used_typescript_bridge);
}
