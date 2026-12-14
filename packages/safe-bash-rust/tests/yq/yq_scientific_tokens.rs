use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_scientific_expression_tokens_match_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/scientific-token-cases.json"),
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
fn jq_scientific_literals_remain_unrestricted() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -nc '[0e3,10e3,0.1e3]'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "[0E+3,1.0E+4,1E+2]\n", "")
    );
}

#[test]
fn yq_rejects_invalid_tokens_before_saving_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yaml",
        b"a: 1\n",
        &Default::default(),
    ))
    .unwrap();
    for (command, error) in [
        ("yq -i '.a = 0e3' /data.yaml", "1:7"),
        ("yq -s '0e3' . /data.yaml", "1:2"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("Error: {error}: lexer: invalid input text \"e3\"\n")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/data.yaml",
                &Default::default()
            ))
            .unwrap(),
            b"a: 1\n"
        );
    }
    let result = shell
        .exec("yq -s '\"piece\" # filename' . /data.yaml")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/piece.yml",
            &Default::default()
        ))
        .unwrap(),
        b"a: 1\n"
    );
}
