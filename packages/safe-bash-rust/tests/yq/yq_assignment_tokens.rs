use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_assignment_tokens_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/assignment-token-cases.json"),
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
            failures.push(format!("{}: {result:?}, expected {expected:?}", command));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_invalid_assignments_preserve_files_and_jq_operators() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yaml",
        b"a: 4\n",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/0.yml",
        b"old\n",
        &Default::default(),
    ))
    .unwrap();
    for operator in ["/", "//"] {
        for command in [
            format!("yq -i '.a {operator}= 2' /data.yaml"),
            format!("yq -s '.a {operator}= 2' . /data.yaml"),
        ] {
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str(), result.stderr),
                (
                    1,
                    "",
                    format!("Error: '{operator}' expects 2 args but there is 1\n")
                )
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/data.yaml",
                    &Default::default()
                ))
                .unwrap(),
                b"a: 4\n"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/0.yml", &Default::default()))
                    .unwrap(),
                b"old\n"
            );
        }
    }
    for (command, expected) in [
        ("jq -nc '4 | . /= 2'", "2\n"),
        ("jq -nc 'null | . //= 2'", "2\n"),
        ("jq -nc '4 | . //= 2'", "4\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, "")
        );
    }
}
