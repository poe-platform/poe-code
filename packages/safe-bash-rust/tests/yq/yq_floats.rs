use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_preserves_float_types_and_spelling() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/float-cases.json"),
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
                "{}: {result:?}, expected {expected:?}",
                string(item.get("name").unwrap())
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_keeps_its_numeric_output() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("jq -nc '[1.0+1, 1/1, 1.0-1]'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "[2,1,0]\n", "")
    );
    let overflow = shell
        .exec("jq -nc '[1e308 * 1e308, -1e308 * 1e308, (1e308 * 1e308) - (1e308 * 1e308)]'")
        .unwrap();
    assert_eq!(
        (
            overflow.exit_code,
            overflow.stdout.as_str(),
            overflow.stderr.as_str()
        ),
        (
            0,
            "[1.7976931348623157e+308,-1.7976931348623157e+308,null]\n",
            ""
        )
    );
}

#[test]
fn yq_json_overflow_preserves_inplace_source() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yaml",
        b"a: 1e308\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("yq -i -ojson '1, (.a *= .a)' /data.yaml")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stdout.is_empty(), "{result:?}");
    assert_eq!(
        result.stderr,
        format!(
            "Error: {}json: unsupported value: +Inf\n",
            "json: error calling MarshalJSON for type *yqlib.CandidateNode: ".repeat(2)
        )
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/data.yaml",
            &Default::default()
        ))
        .unwrap(),
        b"a: 1e308\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_computed_float_spelling_reaches_saved_files_and_split_names() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/float.yaml",
        b"a: 1.0\n",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "yq -i '.a *= 1000000' /float.yaml",
        "yq -s '1 / 100000' .a /float.yaml",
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
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/float.yaml",
            &Default::default()
        ))
        .unwrap(),
        b"a: 1e+06\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/1e-05.yml",
            &Default::default()
        ))
        .unwrap(),
        b"1e+06\n"
    );
}
