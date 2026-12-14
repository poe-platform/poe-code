use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_decimal_tokens_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/decimal-token-cases.json"),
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
fn yq_malformed_decimal_fails_before_publishing_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yaml",
        b"a: old\n",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "yq -i '.a = 1.e3' /data.yaml",
        "yq -s '1.e3' . /data.yaml",
        "yq -i '.a = 1-1' /data.yaml",
        "yq -s '1-1' . /data.yaml",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (
                1,
                "",
                "Error: bad expression, please check expression syntax\n"
            )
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
        assert!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/1.e3.yml",
                &Default::default()
            ))
            .is_err()
        );
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/0.yml", &Default::default())).is_err()
        );
    }
}

#[test]
fn jq_keeps_its_own_signed_number_syntax() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (expression, expected) in [
        ("1-1", "0\n"),
        ("1 -1", "0\n"),
        ("- 1", "-1\n"),
        ("-(1)", "-1\n"),
    ] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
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

#[test]
fn jq_keeps_its_decimal_token_syntax() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -nc '[1.,1.e3]'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "[1,1E+3]\n", "")
    );
}
