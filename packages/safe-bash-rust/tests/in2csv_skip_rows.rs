use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xlsx_skipped_rows_preserve_empty_headers_and_input() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-csvkit/src/fixtures/xlsx-skip.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let bytes = include_bytes!("fixtures/skip-rows.xlsx");
    let mut failures = Vec::new();
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!("expected args")
        };
        let text = |value: &Value| {
            let Value::String(value) = value else {
                panic!("expected string")
            };
            String::from_utf16(value).unwrap()
        };
        let options = args.iter().map(text).collect::<Vec<_>>().join(" ");
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.xlsx",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("in2csv {options} /input.xlsx"))
            .unwrap();
        if result.exit_code != 0
            || result.stdout != text(case.get("stdout").unwrap())
            || !result.stderr.is_empty()
            || result.used_typescript_bridge
        {
            failures.push(format!("{options}: {result:?}"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.xlsx",
                &Default::default()
            ))
            .unwrap(),
            bytes
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
