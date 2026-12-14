use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
    vfs::stream_string_to_bytes,
};
use std::sync::Arc;

#[test]
fn metadata_encoding_matches_recorded_poppler_through_shell_bytes_and_redirection() {
    let fixture = json::parse(
        include_bytes!("fixtures/pdfinfo-encoding.json"),
        Default::default(),
    )
    .unwrap();
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!()
        };
        String::from_utf16(value).unwrap()
    };
    let pdf = base64_decode(&text(fixture.get("pdf").unwrap())).unwrap();
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &pdf,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!()
    };
    for case in cases {
        let Value::Array(args) = case.get("args").unwrap() else {
            panic!()
        };
        let command = format!(
            "pdfinfo {} /in.pdf",
            args.iter().map(text).collect::<Vec<_>>().join(" ")
        );
        let expected = base64_decode(&text(case.get("stdout").unwrap())).unwrap();
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{command}"
        );
        let result = shell.exec(&format!("{command} > /out")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            expected,
            "{command} redirected"
        );
    }
}
