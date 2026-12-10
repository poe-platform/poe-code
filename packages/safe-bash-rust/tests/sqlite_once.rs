use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_once_matches_native_script_output() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-sqlite3/src/once-cases.json"),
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
    for item in cases {
        let (mut shell, fs) = Shell::with_memory_fs();
        if let Some(Value::Object(inputs)) = item.get("inputs") {
            for (path, content) in inputs {
                run_fuse_future(async {
                    let fixture_fs = fs.fuse();
                    let fixture_path = &format!("/{}", String::from_utf16(path).unwrap());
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
                "sqlite3 :memory:",
                ExecOptions {
                    stdin: Some(string(item.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        let name = string(item.get("name").unwrap());
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, string(item.get("stdout").unwrap()), String::new()),
            "{name}"
        );
        assert!(!result.used_typescript_bridge);
        let Value::Object(files) = item.get("files").unwrap() else {
            panic!("files")
        };
        for (path, expected) in files {
            let path = format!("/{}", String::from_utf16(path).unwrap());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    (&path).as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                string(expected).as_bytes(),
                "{name}: {path}"
            );
        }
        assert!(
            !stat_fuse_path(&fs.fuse(), b"/stdout", &Default::default()).is_ok(),
            "{name}"
        );
    }
}
