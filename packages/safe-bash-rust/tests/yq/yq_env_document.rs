use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn environment_decodes_first_yaml_document() {
    let Value::Array(mut cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/env-document-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let Value::Array(headers) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/env-header-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("headers")
    };
    cases.extend(headers);
    let Value::Array(metadata) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/env-metadata-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("metadata")
    };
    cases.extend(metadata);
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
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: case.get("input").map(text),
                    ..Default::default()
                },
            )
            .unwrap();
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
fn environment_yaml_obeys_limits() {
    for limits in [
        safe_bash_rust::ShellLimits {
            max_loop_iterations: 20,
            ..Default::default()
        },
        safe_bash_rust::ShellLimits {
            max_memory_bytes: 65536,
            ..Default::default()
        },
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell
            .exec(&format!(
                "export YQ_PARITY_VALUE='[{}]'",
                "1,".repeat(40000)
            ))
            .unwrap();
        shell.set_limits(limits);
        let result = shell.exec("yq -n 'env(YQ_PARITY_VALUE)'").unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains("limit"), "{result:?}");
    }
}
