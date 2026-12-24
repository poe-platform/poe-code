use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn string(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected fixture string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn selected_page_numbering_matches_recorded_gnu_pr() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-pr/src/numbering-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected fixture array")
    };
    for fixture in cases {
        let fs = MemoryVfs::new();
        let Value::Object(files) = fixture.get("files").unwrap() else {
            panic!("expected fixture files")
        };
        for (path, contents) in files {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                String::from_utf16(path).unwrap().as_bytes(),
                string(contents).as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC0".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let Value::Array(args) = fixture.get("args").unwrap() else {
            panic!("expected fixture arguments")
        };
        let command = format!(
            "pr {}",
            args.iter()
                .map(|arg| format!("'{}'", string(arg)))
                .collect::<Vec<_>>()
                .join(" ")
        );
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(string(fixture.get("input").unwrap())),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stderr.as_str(),
                result.stdout.as_str()
            ),
            (0, "", string(fixture.get("stdout").unwrap()).as_str()),
            "{}",
            string(fixture.get("name").unwrap())
        );
        assert!(!result.used_typescript_bridge);
    }
}
