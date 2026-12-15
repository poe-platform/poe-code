use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn records(report: &str) -> Vec<&str> {
    let mut records = report.split("FieldStateOption: ").collect::<Vec<_>>();
    records.sort_unstable();
    records
}

#[test]
fn choice_reports_preserve_export_display_pairs_and_charge_both_lines() {
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/choice-options.json"),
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
        for operation in ["dump_data_fields", "dump_data_fields_utf8"] {
            let Value::String(expected) = case.get(operation).unwrap() else {
                panic!("report")
            };
            let expected = String::from_utf16(expected).unwrap();
            for limit in [expected.len() - 1, expected.len()] {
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
                    max_output_bytes: limit,
                    ..Default::default()
                });
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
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
                let output =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                        .unwrap();
                if limit < expected.len() {
                    assert_ne!(result.exit_code, 0, "{result:?}");
                    assert_eq!(output, b"KEEP");
                } else {
                    assert_eq!(result.exit_code, 0, "{result:?}");
                    assert_eq!(
                        records(std::str::from_utf8(&output).unwrap()),
                        records(&expected)
                    );
                }
                assert!(result.stdout.is_empty());
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default()))
                        .unwrap(),
                    input
                );
            }
        }
    }
}
