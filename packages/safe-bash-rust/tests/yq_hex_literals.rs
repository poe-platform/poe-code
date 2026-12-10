use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_hex_literals_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/hex-literal-cases.json"),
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
        if let Some(Value::Object(files)) = item.get("files") {
            for (path, content) in files.iter() {
                let path = String::from_utf16(path).unwrap();
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = &format!("/{path}");
                    mkdir_fuse_path(
                        &fixture_fs,
                        dirname_posix_path(fixture_path).as_bytes(),
                        &FuseMkdirPathOptions {
                            recursive: true,
                            ..Default::default()
                        },
                    )
                    .await?;
                    write_fuse_file(
                        &fixture_fs,
                        fixture_path.as_bytes(),
                        string(content).as_bytes(),
                        &Default::default(),
                    )
                    .await
                })
                .unwrap();
            }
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
        if let Some(Value::Object(files)) = item.get("expectedFiles") {
            for (path, content) in files.iter() {
                let path = String::from_utf16(path).unwrap();
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        (&format!("/{path}")).as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    string(content).as_bytes(),
                    "{command}"
                );
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_hex_and_arithmetic_overflow_do_not_publish_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yaml",
        b"a: old\n",
        &Default::default(),
    ))
    .unwrap();
    for (expression, message) in [
        (
            "0x8000000000000000",
            "strconv.ParseInt: parsing \"8000000000000000\": value out of range",
        ),
        (
            "9223372036854775807 + 1",
            "9223372036854775807 + 1 overflows int64",
        ),
    ] {
        for command in [
            format!("yq -i '.a = ({expression})' /data.yaml"),
            format!("yq -s '{expression}' . /data.yaml"),
        ] {
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", format!("Error: {message}\n").as_str())
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/data.yaml",
                    &Default::default()
                ))
                .unwrap(),
                b"a: old\n"
            );
        }
    }
}

#[test]
fn jq_does_not_accept_yq_hex_literals() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -nc 0xff").unwrap();
    assert_eq!(result.exit_code, 3);
    assert!(result.stdout.is_empty());
    assert!(result.stderr.contains("compile error"));
}
