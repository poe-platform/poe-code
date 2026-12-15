use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn field_reports_include_nonterminal_records_and_charge_their_bytes() {
    let fixtures = json::parse(
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/nonterminal-fields.json"),
        Default::default(),
    )
    .unwrap();
    let bytes = |name: &str| {
        let Value::String(text) = fixtures.get(name).unwrap() else {
            panic!("fixture string")
        };
        text.iter()
            .map(|c| u8::try_from(*c).unwrap())
            .collect::<Vec<_>>()
    };
    let report = String::from_utf8(bytes("report")).unwrap();
    for mode in ["nested", "terminal", "widgets", "nonvisual", "empty-kids"] {
        let input = bytes(mode);
        let expected = if mode == "terminal" {
            report[..126].replace("group.answer", "answer")
        } else if mode == "nonvisual" {
            report[..126].to_owned()
        } else {
            report.clone()
        };
        for operation in ["dump_data_fields", "dump_data_fields_utf8"] {
            for destination in ["-", "/out"] {
                for limit in [126, expected.len() - 1, expected.len(), expected.len() + 1] {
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
                    for (path, data) in [(b"/in".as_slice(), input.as_slice()), (b"/out", b"KEEP")]
                    {
                        run_fuse_future(write_fuse_file(
                            &fs.fuse(),
                            path,
                            data,
                            &Default::default(),
                        ))
                        .unwrap();
                    }
                    let result = shell
                        .exec(&format!("pdftk /in {operation} output {destination}"))
                        .unwrap();
                    let output =
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                            .unwrap();
                    if limit < expected.len() {
                        assert_ne!(result.exit_code, 0, "{mode}, {limit}: {result:?}");
                        assert!(result.stdout.is_empty(), "{result:?}");
                        assert_eq!(output, b"KEEP");
                    } else {
                        assert_eq!(result.exit_code, 0, "{mode}, {limit}: {result:?}");
                        if destination == "-" {
                            assert_eq!(result.stdout, expected);
                            assert_eq!(output, b"KEEP");
                        } else {
                            assert_eq!(output, expected.as_bytes());
                            assert!(result.stdout.is_empty());
                        }
                    }
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default()))
                            .unwrap(),
                        input
                    );
                }
            }
        }
    }
}
