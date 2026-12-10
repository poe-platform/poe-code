use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_preserves_nonfinite_floats() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-yq/src/nonfinite-cases.json"),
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
        if let Some(Value::Array(files)) = item.get("files") {
            for file in files {
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = &string(file.get("path").unwrap());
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
                        string(file.get("before").unwrap()).as_bytes(),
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
        if item.get("exitCode") != Some(&Value::Number(result.exit_code as f64))
            || result.stderr != string(item.get("stderr").unwrap())
            || result.stdout != expected
        {
            failures.push(format!(
                "{}: {result:?}, expected {expected:?}",
                string(item.get("name").unwrap())
            ));
        }
        if let Some(Value::Array(files)) = item.get("files") {
            for file in files {
                let actual = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    (&string(file.get("path").unwrap())).as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let expected = string(file.get("after").unwrap());
                if actual != expected.as_bytes() {
                    failures.push(format!(
                        "{} saved file: {:?}, expected {expected:?}",
                        string(item.get("name").unwrap()),
                        String::from_utf8_lossy(&actual)
                    ));
                }
            }
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn jq_nonfinite_number_types_are_unchanged() {
    let (mut shell, _) = Shell::with_memory_fs();
    for expression in ["nan | type", "infinite | type"] {
        let result = shell.exec(&format!("jq -n '{expression}'")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "\"number\"\n", "")
        );
        assert!(!result.used_typescript_bridge);
    }
}
