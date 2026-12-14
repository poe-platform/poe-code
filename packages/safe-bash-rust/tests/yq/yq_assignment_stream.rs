use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

// Expected outputs captured from Mike yq 4.54.3.
#[test]
fn yq_assignment_stream_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/yq-assignment-stream.json"),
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
        let command = format!("yq '{}'", string(item.get("expression").unwrap()));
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
        if result.exit_code != 0 || !result.stderr.is_empty() || result.stdout != expected {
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
fn yq_assignment_stream_writes_only_the_completed_root() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.yml",
        b"a: 0\n",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "yq -i '.a = (1,2)' /input.yml; cat /input.yml",
        "yq -s '$index' '.a = (1,2)' /input.yml; cat /0.yml",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "a: 2\n", ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/1.yml", &Default::default())).is_err());
}

#[test]
fn jq_assignment_stream_cardinality_is_unchanged() {
    for (expression, expected) in [
        (".a = (1,2)", "{\"a\":1}\n{\"a\":2}\n"),
        (".a |= (1,2)", "{\"a\":1}\n"),
        (".a = empty", ""),
        (".a |= empty", "{}\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("jq -c '{expression}'"),
                ExecOptions {
                    stdin: Some("{\"a\":0}".into()),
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
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
