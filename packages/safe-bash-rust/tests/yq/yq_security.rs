use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_security_validates_operations_before_execution() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-security.json"),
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
        let (mut shell, fs) = Shell::with_memory_fs();
        shell.exec("export YQ_PARITY_VALUE=7").unwrap();
        let entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>();
        let result = shell.exec(&command).unwrap();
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
        if let Some(Value::Object(files)) = item.get("files") {
            for (path, expected) in files.iter() {
                let path = String::from_utf16(path).unwrap();
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        format!("/{path}").as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    string(expected).as_bytes(),
                    "{command}"
                );
            }
        }
        if code != 0 {
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                    .unwrap()
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect::<Vec<_>>(),
                entries,
                "{command}"
            );
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_security_checks_expression_files_before_input_or_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/expression",
        b"strenv(YQ_PARITY_VALUE)",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yml",
        b"value: preserve\n",
        &Default::default(),
    ))
    .unwrap();
    let entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect::<Vec<_>>();
    for command in [
        "yq --security-disable-env-ops --from-file /expression -i /data.yml",
        "yq --security-disable-env-ops --split-exp-file /expression -n 42",
        "yq --security-disable-env-ops --split-exp 'strenv(YQ_PARITY_VALUE)' -n 'error(\"must not execute\")'",
        "yq --security-disable-env-ops --split-exp 'strenv(YQ_PARITY_VALUE)' -n 'select(false)'",
        "yq --security-disable-env-ops 'strenv(YQ_PARITY_VALUE)' /missing.yml",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "Error: env operations have been disabled\n"),
            "{command}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/data.yml",
                &Default::default()
            ))
            .unwrap(),
            b"value: preserve\n"
        );
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>(),
            entries
        );
        assert!(!result.used_typescript_bridge);
    }
}
