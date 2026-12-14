use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_null_fallback_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/null-fallback-cases.json"),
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
fn yq_null_fallback_reaches_saved_files_without_changing_jq() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yaml",
        b"a: null\nb: null\n",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "yq -s '\"result\"' '.a |= . // .b // 2' /data.yaml",
        "yq -i '.a |= . // .b // 2' /data.yaml",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.yml",
                &Default::default()
            ))
            .unwrap(),
            b"a:\n  b: null\nb: null\n"
        );
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/data.yaml",
            &Default::default()
        ))
        .unwrap(),
        b"a:\n  b: null\nb: null\n"
    );
    for (expression, expected) in [
        (".a |= . // .b // 2", "{\"a\":null}\n"),
        (".a |= (. // .b // 2)", "{\"a\":2}\n"),
        (".a = .a // 2", "{\"a\":null}\n"),
        (".a = (.a // 2)", "{\"a\":2}\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("jq -c '{expression}'"),
                ExecOptions {
                    stdin: Some("{\"a\":null}".into()),
                    ..Default::default()
                },
            )
            .unwrap();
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
