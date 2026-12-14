use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_root_block_rendering_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/root-block-render-cases.json"),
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
    for item in cases {
        let Value::Array(args) = item.get("args").unwrap() else {
            panic!("args")
        };
        let command = format!(
            "yq {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string(item.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let expected = string(item.get("stdout").unwrap());
        let code = if let Some(Value::Number(code)) = item.get("exitCode") {
            code.to_string().parse::<i32>().unwrap()
        } else {
            0
        };
        let stderr = item.get("stderr").map(string).unwrap_or_default();
        if result.exit_code != code || result.stderr != stderr || result.stdout != expected {
            failures.push(format!(
                "{} on {:?}: {result:?}, expected {expected:?}",
                command,
                string(item.get("input").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
        if args.len() == 2 && string(&args[1]) == "." {
            let input = string(item.get("input").unwrap());
            let saved = shell.exec(&format!(
                "printf '%s' '{}' > /block.yaml; yq --unwrapScalar=false -i '.' /block.yaml; cat /block.yaml",
                input.replace('\'', "'\\''")
            )).unwrap();
            assert_eq!((saved.exit_code, saved.stderr.as_str(), saved.stdout.as_str()), (code, stderr.as_str(), expected.as_str()), "saved {input:?}");
            let original = shell.exec_with_options("yq -ojson -I0 .", ExecOptions {stdin: Some(input), ..Default::default()}).unwrap();
            let reopened = shell.exec("yq -ojson -I0 . /block.yaml").unwrap();
            assert_eq!((reopened.exit_code, reopened.stdout, reopened.stderr), (original.exit_code, original.stdout, original.stderr));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
