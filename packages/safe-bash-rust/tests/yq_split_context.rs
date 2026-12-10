use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_split_context_matches_native() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/split-context-cases.json"),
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
        if let Some(Value::Object(files)) = item.get("files") {
            for (path, expected) in files.iter() {
                let path = String::from_utf16(path).unwrap();
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        (&format!("/{path}")).as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    string(expected).as_bytes(),
                    "{command}"
                );
            }
            if files.is_empty() {
                assert!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.yml", &Default::default()))
                        .is_err()
                );
            }
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn yq_bounds_retained_split_candidates_before_writing_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/saved.json",
        b"keep\n",
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 24576,
        ..Default::default()
    });
    let result = shell
        .exec_with_options(
            "yq -ojson -I0 -s '\"saved\"' '.[]'",
            ExecOptions {
                stdin: Some(format!("[{}]", ["1"; 100].join(","))),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("maxMemoryBytes"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/saved.json",
            &Default::default()
        ))
        .unwrap(),
        b"keep\n"
    );
}
