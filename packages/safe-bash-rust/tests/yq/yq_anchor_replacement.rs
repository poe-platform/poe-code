use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_anchor_replacement_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-yq/src/anchor-replacement-cases.json"),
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
fn anchored_mapping_slice_survives_save_and_reload() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/anchors.yaml",
        b"a: {b: 1, c: 2}\ntarget: &saved [old]\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("yq -i '.target = .a[0:2]' /anchors.yaml && yq -ojson -I0 . /anchors.yaml")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "{\"a\":{\"b\":1,\"c\":2},\"target\":[\"b\",1]}\n", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/anchors.yaml",
            &Default::default()
        ))
        .unwrap(),
        b"a: {b: 1, c: 2}\ntarget: &saved !!map\n  - b\n  - 1\n"
    );
    assert!(!result.used_typescript_bridge);
}
