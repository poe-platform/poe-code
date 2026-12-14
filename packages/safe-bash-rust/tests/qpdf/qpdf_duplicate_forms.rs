use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn duplicate(input: &[u8], range: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.pdf",
        input,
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
    let result = shell
        .exec(&format!("qpdf a.pdf --pages . {range} -- result.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    shell
}

#[test]
fn repeated_pages_have_distinct_field_names_and_preserve_values() {
    for (range, expected) in [
        ("1,1,3", vec!["A_field", "A_field+1"]),
        ("1,1,1,3", vec!["A_field", "A_field+1", "A_field+2"]),
        ("1,3", vec!["A_field"]),
        ("1,3,1,1", vec!["A_field", "A_field+1", "A_field+2"]),
    ] {
        let mut shell = duplicate(include_bytes!("../fixtures/qpdf-duplicate-form.pdf"), range);
        let report = shell
            .exec("qpdf result.pdf --json --json-key=acroform")
            .unwrap();
        assert_eq!(report.exit_code, 0, "{}", report.stderr);
        let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
        let Value::Array(fields) = report.get("acroform").unwrap().get("fields").unwrap() else {
            panic!("missing fields: {report:?}");
        };
        let names: Vec<_> = fields
            .iter()
            .map(|field| {
                assert_eq!(
                    field.get("value"),
                    Some(&Value::String("u:A_value".encode_utf16().collect()))
                );
                let Value::String(name) = field.get("fullname").unwrap() else {
                    panic!()
                };
                String::from_utf16(name).unwrap()
            })
            .collect();
        assert_eq!(names, expected, "range {range}");
    }
}

#[test]
fn repeated_parented_widgets_preserve_the_field_hierarchy() {
    let mut shell = duplicate(
        include_bytes!("../fixtures/qpdf-duplicate-parent-form.pdf"),
        "1,1,3",
    );
    let report = shell
        .exec("qpdf result.pdf --json --json-key=acroform")
        .unwrap();
    assert_eq!(report.exit_code, 0, "{}", report.stderr);
    assert!(
        report.stdout.contains("Parent.A_field"),
        "{}",
        report.stdout
    );
    assert!(
        report.stdout.contains("Parent+1.A_field"),
        "{}",
        report.stdout
    );
}
