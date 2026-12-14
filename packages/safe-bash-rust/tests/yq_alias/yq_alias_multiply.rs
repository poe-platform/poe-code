use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_alias_multiply_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/alias-multiply-cases.json"),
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
        for saved in [false, true] {
            let Value::Array(args) = item.get("args").unwrap() else {
                panic!("args")
            };
            let mut command = format!(
                "yq {}{}",
                if saved { "-i " } else { "" },
                args.iter()
                    .map(|arg| format!("'{}'", string(arg).replace('\'', "'\\''")))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            let (mut shell, fs) = Shell::with_memory_fs();
            let input = string(item.get("input").unwrap());
            if saved {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/data.yaml",
                    input.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                command.push_str(" /data.yaml");
            }
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some(string(item.get("input").unwrap())),
                        ..Default::default()
                    },
                )
                .unwrap();
            let output = string(item.get("stdout").unwrap());
            let expected = if saved { String::new() } else { output.clone() };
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
            if saved {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/data.yaml",
                        &Default::default()
                    ))
                    .unwrap(),
                    if code == 0 {
                        output.as_bytes()
                    } else {
                        input.as_bytes()
                    },
                    "{command}"
                );
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_multiplication_keeps_json_number_and_string_semantics() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (expression, expected) in [
        ("2 * 1.5", "3\n"),
        ("2 * \"2\"", "22\n"),
        ("\"2\" * 2", "22\n"),
        ("\"n\" * 1.5", "n\n"),
    ] {
        let result = shell.exec(&format!("jq -nr '{expression}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert!(result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_alias_repetition_is_bounded_before_allocation() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec_with_options(
            "yq '1000000 * .b'",
            ExecOptions {
                stdin: Some("a: &n 7\nb: *n\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.contains("maxValueBytes"), "{result:?}");
    assert!(!result.used_typescript_bridge);
}
