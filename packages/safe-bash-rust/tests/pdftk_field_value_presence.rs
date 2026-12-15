use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn field_reports_preserve_current_value_presence_without_changing_fdf() {
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/field-value-presence.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixtures.get("cases").unwrap() else {
        panic!("cases")
    };
    for case in cases {
        let Value::String(pdf) = case.get("pdf").unwrap() else {
            panic!("PDF")
        };
        let input = pdf
            .iter()
            .map(|c| u8::try_from(*c).unwrap())
            .collect::<Vec<_>>();
        let text = |key: &str| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!("fixture string")
            };
            String::from_utf16(value).unwrap()
        };
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_memory_bytes: 64 * 1024 * 1024,
            ..Default::default()
        });
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for operation in ["dump_data_fields", "dump_data_fields_utf8", "generate_fdf"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/out",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("pdftk /in {operation} output /out"))
                .unwrap();
            assert_eq!(
                result.exit_code,
                0,
                "{} {operation}: {result:?}",
                text("name")
            );
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty());
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            let output = String::from_utf8(output).unwrap();
            if operation == "generate_fdf" {
                assert!(
                    output.contains(&format!("/V ({})", text("fdfValue"))),
                    "{output}"
                );
            } else {
                assert_eq!(output, text("report"), "{} {operation}", text("name"));
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                input
            );
        }
    }
}
