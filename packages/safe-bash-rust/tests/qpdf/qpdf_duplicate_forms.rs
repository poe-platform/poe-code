use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn duplicate(input: &[u8], selection: &str) -> Shell {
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
        .exec(&format!("qpdf a.pdf {selection} result.pdf"))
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
        ("1 . 1,3", vec!["A_field", "A_field+1"]),
        ("1 . 1 . 1,3", vec!["A_field", "A_field+1", "A_field+2"]),
        ("1,3,1,1", vec!["A_field", "A_field+1", "A_field+2"]),
    ] {
        let mut shell = duplicate(
            include_bytes!("../fixtures/qpdf-duplicate-form.pdf"),
            &format!("--pages . {range} --"),
        );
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
    for selection in ["--pages . 1,1,3 --", "--pages . 1 . 1,3 --"] {
        let mut shell = duplicate(
            include_bytes!("../fixtures/qpdf-duplicate-parent-form.pdf"),
            selection,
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
}

#[test]
fn repeated_source_groups_keep_every_field_addressable() {
    for (selection, expected) in [
        (
            "--pages . 1-2 . 1-2 --",
            vec!["calcA", "calcB", "calcA+1", "calcB+1"],
        ),
        (
            "--collate --pages . 1-2 . 1-2 --",
            vec!["calcA", "calcA+1", "calcB", "calcB+1"],
        ),
        ("--pages . 1 . 2 --", vec!["calcA", "calcB"]),
        ("--pages . 1,1,2 --", vec!["calcA", "calcA+1", "calcB"]),
    ] {
        // Recorded native qpdf names for the two-page form relationship fixture.
        let mut shell = duplicate(
            include_bytes!("../fixtures/qpdf-form-relationships.pdf"),
            selection,
        );
        for filled in [false, true] {
            if filled {
                let answers: String = expected
                    .iter()
                    .enumerate()
                    .map(|(i, name)| {
                        format!("<field name=\"{name}\"><value>answer{i}</value></field>")
                    })
                    .collect();
                let result = shell.exec(&format!(
                    "printf '%s' '<xfdf><fields>{answers}</fields></xfdf>' > answers.xfdf; pdftk result.pdf fill_form answers.xfdf output filled.pdf"
                )).unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
            }
            let path = if filled { "filled.pdf" } else { "result.pdf" };
            let report = shell
                .exec(&format!("qpdf {path} --json --json-key=acroform"))
                .unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
            let Value::Array(fields) = report.get("acroform").unwrap().get("fields").unwrap()
            else {
                panic!()
            };
            assert_eq!(fields.len(), expected.len());
            let mut objects = std::collections::BTreeSet::new();
            for (i, (field, name)) in fields.iter().zip(&expected).enumerate() {
                assert_eq!(
                    field.get("fullname"),
                    Some(&Value::String(name.encode_utf16().collect())),
                    "{selection}"
                );
                let value = if filled {
                    format!("u:answer{i}")
                } else if name.starts_with("calcA") {
                    "u:1".into()
                } else {
                    "u:2".into()
                };
                assert_eq!(
                    field.get("value"),
                    Some(&Value::String(value.encode_utf16().collect()))
                );
                assert_eq!(
                    field.get("defaultvalue"),
                    Some(&Value::String("u:0".encode_utf16().collect()))
                );
                assert_eq!(
                    field.get("pageposfrom1"),
                    Some(&Value::Number((i + 1) as f64))
                );
                let Value::String(object) = field.get("object").unwrap() else {
                    panic!()
                };
                assert!(
                    objects.insert(object.clone()),
                    "fields share an object: {selection}"
                );
            }
        }
    }
}
