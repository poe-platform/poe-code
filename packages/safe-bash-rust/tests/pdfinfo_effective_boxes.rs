use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn effective_boxes_match_poppler_without_mutating_inputs() {
    for input in [
        include_bytes!("fixtures/pdfinfo-effective-boxes.json").as_slice(),
        include_bytes!("fixtures/pdfinfo-box-ranges.json").as_slice(),
    ] {
        let fixture = json::parse(input, Default::default()).unwrap();
        let text = |value: &Value| {
            let Value::String(value) = value else {
                panic!()
            };
            String::from_utf16(value).unwrap()
        };
        let bytes = base64_decode(&text(fixture.get("pdf").unwrap())).unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let fs = Arc::new(MemoryVfs::new());
        for (path, content) in [
            (b"/in.pdf".as_slice(), bytes.as_slice()),
            (b"/KEEP", b"keep"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                content,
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
        let mut failures = Vec::new();
        for sample in cases {
            let name = text(sample.get("name").unwrap());
            let Value::Array(args) = sample.get("args").unwrap() else {
                panic!()
            };
            let flags = args.iter().map(text).collect::<Vec<_>>().join(" ");
            let result = shell.exec(&format!("pdfinfo {flags}")).unwrap();
            let Value::Number(status) = sample.get("status").unwrap() else {
                panic!()
            };
            assert!(!result.used_typescript_bridge);
            let expected = (
                *status as i32,
                text(sample.get("stdout").unwrap()),
                text(sample.get("stderr").unwrap()),
            );
            let actual = (result.exit_code, result.stdout, result.stderr);
            if actual != expected {
                failures.push(format!("{name}: {actual:?} != {expected:?}"));
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                bytes
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/KEEP", &Default::default())).unwrap(),
                b"keep"
            );
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}
