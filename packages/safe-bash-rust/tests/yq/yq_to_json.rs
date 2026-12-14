use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_to_json_match_native() {
    let Value::Array(mut cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/to-json-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let Value::Array(merge_cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/json-merge-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    cases.extend(merge_cases);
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
        if let Some(value) = item.get("env").and_then(|env| env.get("DOC")) {
            let setup = shell
                .exec(&format!(
                    "export DOC='{}'",
                    string(value).replace('\'', "'\\''")
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
        }
        let mut result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string(item.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        if item.get("warning") == Some(&Value::Bool(true)) {
            assert!(
                result
                    .stderr
                    .contains("--yaml-fix-merge-anchor-to-spec is false"),
                "{result:?}"
            );
            result.stderr.clear();
        }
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
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_to_json_bounds_encoding_allocations() {
    for expression in ["to_json(1000000)", "to_json(1000)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(safe_bash_rust::ShellLimits {
            max_memory_bytes: 4096,
            ..Default::default()
        });
        let result = shell
            .exec_with_options(
                &format!("yq '{expression}'"),
                ExecOptions {
                    stdin: Some("a: [1, 2, 3, 4]\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_json_merge_bounds_output_and_cycles() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/json-merge-errors.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!("string")
        };
        String::from_utf16(value).unwrap()
    };
    let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
    for item in cases {
        for environment in [false, true] {
            let Value::Array(args) = item.get("args").unwrap() else {
                panic!("args")
            };
            let mut args: Vec<_> = args.iter().map(text).collect();
            let input = text(item.get("input").unwrap());
            let (mut shell, _) = Shell::with_memory_fs();
            if environment {
                shell
                    .exec(&format!("export DOC={}", quote(&input)))
                    .unwrap();
                args.insert(0, "-n".into());
                let last = args.last_mut().unwrap();
                *last = format!("env(DOC) | {last}");
            }
            if let Some(Value::Number(limit)) = item.get("maxOutputBytes") {
                shell.set_limits(safe_bash_rust::ShellLimits {
                    max_output_bytes: *limit as usize,
                    ..Default::default()
                });
            }
            let result = shell.exec_with_options(
                &format!(
                    "yq {}",
                    args.iter()
                        .map(|arg| quote(arg))
                        .collect::<Vec<_>>()
                        .join(" ")
                ),
                ExecOptions {
                    stdin: Some(if environment { String::new() } else { input }),
                    ..Default::default()
                },
            );
            if item
                .get("maxOutputBytes")
                .is_some_and(|limit| matches!(limit, Value::Number(_)))
            {
                assert!(result.unwrap_err().contains("maxOutputBytes"));
                continue;
            }
            let result = result.unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stdout.is_empty(), "{result:?}");
            let Value::Array(errors) = item.get("error").unwrap() else {
                panic!("errors")
            };
            assert!(
                errors
                    .iter()
                    .any(|error| result.stderr.contains(&text(error))),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
