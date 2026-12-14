use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}
fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn selection_preserves_primary_catalog() {
    for (kind, input) in [
        (
            "array",
            include_bytes!("../fixtures/qpdf-catalog-array.pdf").as_slice(),
        ),
        (
            "goto",
            include_bytes!("../fixtures/qpdf-catalog-goto.pdf").as_slice(),
        ),
    ] {
        for range in ["2,1", "2,2,1", "1"] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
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
            for mode in ["keep", "remove", "empty"] {
                let command = if mode == "empty" {
                    format!("qpdf --empty --pages in.pdf {range} -- out.pdf")
                } else {
                    let flags = if mode == "remove" {
                        "--remove-metadata --remove-structure"
                    } else {
                        ""
                    };
                    format!("qpdf in.pdf --pages . {range} -- {flags} out.pdf")
                };
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
                assert!(!result.used_typescript_bridge);
                let result = shell.exec("qpdf out.pdf --json").unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
                let objects = &array(report.get("qpdf").unwrap())[1];
                let root = objects
                    .get("trailer")
                    .unwrap()
                    .get("value")
                    .unwrap()
                    .get("/Root")
                    .unwrap();
                let catalog = objects
                    .get(&format!("obj:{}", text(root)))
                    .unwrap()
                    .get("value")
                    .unwrap();
                if mode == "empty" {
                    for key in ["/OpenAction", "/Lang", "/Metadata", "/Custom"] {
                        assert!(catalog.get(key).is_none());
                    }
                    continue;
                }
                assert_eq!(
                    text(catalog.get("/Lang").expect("catalog language")),
                    "u:fr-FR"
                );
                assert_eq!(
                    catalog
                        .get("/ViewerPreferences")
                        .unwrap()
                        .get("/DisplayDocTitle"),
                    Some(&Value::Bool(true))
                );
                assert_eq!(text(catalog.get("/PageMode").unwrap()), "/UseOutlines");
                assert_eq!(text(catalog.get("/PageLayout").unwrap()), "/TwoColumnLeft");
                let names = catalog
                    .get("/Names")
                    .unwrap()
                    .get("/EmbeddedFiles")
                    .unwrap()
                    .get("/Names")
                    .unwrap();
                assert_eq!(array(catalog.get("/AF").unwrap())[0], array(names)[1]);
                let attachment = shell
                    .exec("qpdf out.pdf --show-attachment=invoice.xml")
                    .unwrap();
                assert_eq!(attachment.stdout, "<invoice/>");
                let pages = array(report.get("pages").unwrap());
                assert_eq!(pages.len(), range.split(',').count());
                let target = if range == "1" {
                    &Value::Null
                } else {
                    pages[0].get("object").unwrap()
                };
                let action = catalog.get("/OpenAction").unwrap();
                let destination = array(if kind == "goto" {
                    action.get("/D").unwrap()
                } else {
                    action
                });
                assert_eq!(&destination[0], target);
                assert_eq!(text(&destination[1]), "/Fit");
                assert_eq!(
                    array(catalog.get("/Custom").unwrap().get("/Nested").unwrap())[0]
                        .get("/Target"),
                    if range == "1" { None } else { Some(target) }
                );
                if mode == "remove" {
                    for key in ["/Metadata", "/MarkInfo", "/StructTreeRoot"] {
                        assert!(catalog.get(key).is_none());
                    }
                } else {
                    assert_eq!(
                        catalog.get("/MarkInfo").unwrap().get("/Marked"),
                        Some(&Value::Bool(false))
                    );
                    assert!(catalog.get("/StructTreeRoot").is_some());
                    let metadata = text(catalog.get("/Metadata").unwrap());
                    let result = shell
                        .exec(&format!(
                            "qpdf out.pdf --show-object={} --filtered-stream-data",
                            metadata.split(' ').next().unwrap()
                        ))
                        .unwrap();
                    assert_eq!(result.stdout, "<metadata/>");
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}
