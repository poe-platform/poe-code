use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_preserves_replacement_whitespace() {
    let Value::Array(cases) = json::parse(
        include_bytes!("fixtures/wdiff-whitespace.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("array")
    };
    for case in cases {
        let get = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("string")
            };
            String::from_utf16(value).unwrap()
        };
        let fs = MemoryVfs::new();
        for (path, key) in [("/a.txt", "old"), ("/b.txt", "new")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                get(key).as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec("wdiff a.txt b.txt").unwrap();
        assert_eq!(result.exit_code, 1, "{}: {result:?}", get("name"));
        assert_eq!(result.stderr, "", "{}", get("name"));
        assert_eq!(result.stdout, get("stdout"), "{}", get("name"));
        assert!(!result.used_typescript_bridge, "{}", get("name"));
    }
}
