use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn json_base64_imports_and_updates_are_atomic() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-qpdf/src/fixtures/json-base64-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    for update in [false, true] {
        for case in &cases {
            let data = json::stringify(case.get("data").unwrap());
            let expected = case.get("hex").unwrap();
            let valid = *expected != Value::Null;
            let input = format!(
                r#"{{"objects":{{
                "obj:1 0 R":{{"value":{{"/Type":"/Catalog","/Pages":"2 0 R","/Payload":"4 0 R"}}}},
                "obj:2 0 R":{{"value":{{"/Type":"/Pages","/Count":0,"/Kids":[]}}}},
                "obj:3 0 R":{{"value":{{"/Title":"u:UPDATED Ω"}}}},
                "obj:4 0 R":{{"stream":{{"dict":{{}},"data":{data}}}}},
                "trailer":{{"value":{{"/Root":"1 0 R","/Info":"3 0 R"}}}}
            }}}}"#
            );
            let fs = Arc::new(MemoryVfs::new());
            let files = [
                (
                    b"/input.pdf".as_slice(),
                    include_bytes!("fixtures/qpdf-json-primary.pdf").as_slice(),
                ),
                (b"/input.json".as_slice(), input.as_bytes()),
                (b"/out.pdf".as_slice(), b"KEEP".as_slice()),
            ];
            for (path, bytes) in files {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let command = if update {
                "qpdf input.pdf --update-from-json=input.json out.pdf"
            } else {
                "qpdf --json-input input.json out.pdf"
            };
            let result = shell
                .exec(&format!("{command} --stream-data=preserve"))
                .unwrap();
            assert_eq!(
                result.exit_code,
                if valid { 0 } else { 2 },
                "{command} {data}: {}",
                result.stderr
            );
            assert!(!result.used_typescript_bridge);
            assert!(result.stdout.is_empty());
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
                before
            );
            for (path, bytes) in files {
                if !valid || path != b"/out.pdf" {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default()))
                            .unwrap(),
                        bytes
                    );
                }
            }
            if valid {
                assert!(result.stderr.is_empty(), "{}", result.stderr);
                let stream = shell
                    .exec("qpdf out.pdf --show-object=4 --raw-stream-data")
                    .unwrap();
                assert_eq!(stream.exit_code, 0, "{}", stream.stderr);
                let actual = safe_bash_rust::vfs::stream_string_to_bytes(&stream.stdout)
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect::<String>();
                let Value::String(hex) = expected else {
                    panic!("expected hex")
                };
                assert_eq!(actual, String::from_utf16(hex).unwrap(), "{data}");
            } else {
                assert!(
                    result.stderr.contains("base64 decode: invalid input"),
                    "{}",
                    result.stderr
                );
            }
        }
    }
}
